import { ConfigError } from '../errors.js'

// An instanceof check also covers proxies whose stringifier or platform
// brand differs from an ordinary form. Let Fetch extract all of these once.
export function isSearchParamsBody(body: BodyInit | null | undefined): body is URLSearchParams {
  return typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams
}

export function snapshotRequestBody(body: BodyInit | null): BodyInit | null {
  if (body === null || typeof body === 'string') {
    return body
  }

  const search = serializeSearchParams(body)
  if (search !== undefined) {
    return new URLSearchParams(search)
  }

  if (ArrayBuffer.isView(body)) return snapshotView(body)

  const arrayBufferSnapshot = snapshotArrayBuffer(body)
  if (arrayBufferSnapshot !== undefined) {
    return arrayBufferSnapshot
  }

  return snapshotFormData(body) ?? body
}

function isBlob(value: unknown): boolean {
  if (typeof Blob === 'undefined') return false
  const size = Object.getOwnPropertyDescriptor(Blob.prototype, 'size')?.get
  if (size === undefined) return value instanceof Blob
  try {
    size.call(value)
    return true
  } catch {
    return false
  }
}

// The native method checks the brand across realms and serializes in one pass.
export function serializeSearchParams(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  try {
    return URLSearchParams.prototype.toString.call(value)
  } catch {
    return undefined
  }
}

// Parsing a form can change its spelling (e.g. %20 becomes +). Retain the
// actual encoding until the owner of this copy edits its fields.
export function copyEncodedForm(encoded: string): URLSearchParams {
  const copy = new URLSearchParams(encoded)
  const canonical = copy.toString()
  if (canonical !== encoded) {
    copy.toString = () => {
      const current = URLSearchParams.prototype.toString.call(copy)
      return current === canonical ? encoded : current
    }
  }
  return copy
}

export function isReadableStream(value: unknown): value is ReadableStream {
  if (typeof ReadableStream === 'undefined' || typeof value !== 'object' || value === null) {
    return false
  }

  // A stream subclass can override its display tag. The native getter checks
  // the brand across realms without reading or locking the upload.
  const lockedGetter = Object.getOwnPropertyDescriptor(
    ReadableStream.prototype,
    'locked',
  )?.get
  if (lockedGetter === undefined) {
    return value instanceof ReadableStream
  }

  try {
    lockedGetter.call(value)
    return true
  } catch {
    return false
  }
}

const typedArrayPrototype: object = Object.getPrototypeOf(Uint8Array.prototype)

function snapshotView(view: ArrayBufferView): Uint8Array<ArrayBuffer> {
  // The intrinsic typed-array tag is undefined for DataView, including across
  // realms. Read the actual span without consulting shadowed view properties.
  const prototype = Reflect.get(typedArrayPrototype, Symbol.toStringTag, view) === undefined
    ? DataView.prototype
    : typedArrayPrototype
  const buffer = Reflect.get(prototype, 'buffer', view)
  const offset = Reflect.get(prototype, 'byteOffset', view)
  const length = Reflect.get(prototype, 'byteLength', view)
  return new Uint8Array(buffer, offset, length).slice()
}

const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!

function snapshotArrayBuffer(body: BodyInit): ArrayBuffer | undefined {
  try {
    arrayBufferByteLength.call(body)
  } catch {
    return undefined
  }
  // Copy through a native view so ArrayBuffer subclass species cannot
  // choose the destination or cause a fallback to the original buffer.
  return new Uint8Array(body as ArrayBuffer).slice().buffer
}

function snapshotFormData(body: BodyInit): FormData | string | undefined {
  if (typeof FormData === 'undefined' || typeof body !== 'object') return undefined
  // Include iframe forms and their proxies, without stringifying unrelated
  // bodies that should go through native validation.
  if (!(body instanceof FormData) && (
    !('append' in body && 'getAll' in body) || isReadableStream(body) || isBlob(body)
  )) {
    return undefined
  }

  const mode = formDataEncoding()
  const entries = getFormDataEntries(body, mode)
  return entries === undefined ? String(body) : copyFormData(entries, mode)
}

function getFormDataEntries(
  body: object,
  mode: FormDataEncoding,
): Iterable<[string, FormDataEntryValue]> | undefined {
  if (mode === 'shape') return hasFormDataShape(body) ? body : undefined
  if (mode === 'instance') return body instanceof FormData ? body : undefined
  try {
    // Native entries work across browser realms but reject unbranded proxies.
    const entries = FormData.prototype.entries.call(body as FormData)
    return mode === 'iterator' ? body as FormData : entries
  } catch {
    return undefined
  }
}

function copyFormData(
  entries: Iterable<[string, FormDataEntryValue]>,
  mode: FormDataEncoding,
): FormData {
  const snapshot = new FormData()
  let NativeFile = typeof File === 'undefined' ? undefined : File
  for (const [name, value] of entries) {
    if (typeof value === 'string') {
      snapshot.append(name, value)
      continue
    }

    try {
      // Iterating encoders read file.stream(). Slicing a transformed file
      // would silently upload its underlying bytes instead.
      if (mode !== 'stored' && value.stream !== Blob.prototype.stream) {
        throw new TypeError('Cannot preserve a custom file stream')
      }
      // Reject incompatible foreign values before File can stringify them.
      const bytes = Blob.prototype.slice.call(value, 0, value.size, value.type)
      NativeFile ??= formDataFileConstructor()
      const file = new NativeFile([bytes], value.name, {
        type: bytes.type,
        lastModified: value.lastModified,
      })
      // Passing a filename here would create another File with a new timestamp.
      snapshot.append(name, file)
    } catch (cause) {
      throw new ConfigError(
        'Cannot safely clone a FormData file for request hooks or retries',
        cause,
      )
    }
  }
  return snapshot
}

// Node 18 provides native File entries through FormData without a global
// File constructor. Derive it from our own entry, never a caller's object.
function formDataFileConstructor(): typeof File {
  const form = new FormData()
  form.append('file', new Blob())
  const file = form.get('file')
  if (!(file instanceof Blob)) throw new TypeError('Native File is unavailable')
  return file.constructor as typeof File
}

type FormDataEncoding = 'shape' | 'instance' | 'iterator' | 'stored'
const formEncoders = new WeakMap<typeof Response, FormDataEncoding>()

// Fetch implementations recognize multipart data by its methods and tag,
// its prototype, or its native brand. Probe once without iterating caller data.
function formDataEncoding() {
  const cached = formEncoders.get(Response)
  if (cached) return cached
  const mode = detectFormDataEncoding()
  formEncoders.set(Response, mode)
  return mode
}

function detectFormDataEncoding(): FormDataEncoding {
  const probe = new FormData()
  let iterated = false
  probe[Symbol.iterator] = () => {
    iterated = true
    return probe.entries()
  }
  // Hide the prototype first, then restore it, then use a genuine form.
  new Response(new Proxy(probe, { getPrototypeOf: () => null }))
  if (iterated) return 'shape'
  new Response(new Proxy(probe, {}))
  if (iterated) return 'instance'
  new Response(probe)
  return iterated ? 'iterator' : 'stored'
}

function hasFormDataShape(value: object): value is FormData {
  const candidate = value as FormData
  return (
    typeof candidate.append === 'function' &&
    typeof candidate.delete === 'function' &&
    typeof candidate.get === 'function' &&
    typeof candidate.getAll === 'function' &&
    typeof candidate.has === 'function' &&
    typeof candidate.set === 'function' &&
    Reflect.get(value, Symbol.toStringTag) === 'FormData'
  )
}
