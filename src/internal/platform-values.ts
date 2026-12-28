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

  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice()
  }

  const arrayBufferSnapshot = snapshotArrayBuffer(body)
  if (arrayBufferSnapshot !== undefined) {
    return arrayBufferSnapshot
  }

  const formDataSnapshot = snapshotFormData(body)
  if (formDataSnapshot !== undefined) {
    return formDataSnapshot
  }

  // Browser Fetch treats unbranded iframe forms as text. Limit this fallback
  // to form-like objects so other inputs still go through native validation.
  if (
    typeof body === 'object' && 'append' in body && 'getAll' in body &&
    !isReadableStream(body) && !isBlob(body)
  ) {
    return String(body)
  }
  return body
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
  if (typeof FormData === 'undefined') {
    return undefined
  }

  if (body instanceof FormData) {
    const mode = formDataEncoding()
    if (!mode.iteratesProxies) {
      try {
        FormData.prototype.has.call(body, '')
      } catch {
        // Fetch converts unbranded proxies to text in these implementations.
        return String(body)
      }
    }
    if (mode.iterates) return copyFormData(body)
  }
  const entries = getFormDataEntries(body)
  return entries === undefined ? undefined : copyFormData(entries)
}

function copyFormData(entries: Iterable<[string, FormDataEntryValue]>): FormData {
  const snapshot = new FormData()
  let NativeFile = typeof File === 'undefined' ? undefined : File
  for (const [name, value] of entries) {
    if (typeof value === 'string') {
      snapshot.append(name, value)
      continue
    }

    try {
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

const formEncoders = new WeakMap<typeof Response, { iterates: boolean; iteratesProxies: boolean }>()

// Fetch may iterate all forms, only branded forms, or read the stored entries
// directly. Probe once per implementation without touching a caller's iterator.
function formDataEncoding() {
  const cached = formEncoders.get(Response)
  if (cached) return cached
  const probe = new FormData()
  let iterated = false
  probe[Symbol.iterator] = () => {
    iterated = true
    return probe.entries()
  }
  new Response(new Proxy(probe, {}))
  const iteratesProxies = iterated
  if (!iteratesProxies) new Response(probe)
  const mode = { iterates: iterated, iteratesProxies }
  formEncoders.set(Response, mode)
  return mode
}

function getFormDataEntries(
  body: BodyInit,
): IterableIterator<[string, FormDataEntryValue]> | undefined {
  try {
    return FormData.prototype.entries.call(body as FormData)
  } catch {
    // Some browser-like runtimes implement each realm with a distinct class
    // whose platform brand cannot be checked by the current realm's intrinsic.
  }

  // A browser reading only native entries will stringify an unbranded
  // proxy, even when the proxy happens to expose working bound methods.
  if (!hasFormDataShape(body) || !formDataEncoding().iterates) {
    return undefined
  }

  try {
    return body.entries()
  } catch {
    return undefined
  }
}

function hasFormDataShape(value: unknown): value is FormData {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as FormData
  try {
    return (
      candidate.constructor?.name === 'FormData' &&
      typeof candidate.append === 'function' &&
      typeof candidate.delete === 'function' &&
      typeof candidate.entries === 'function' &&
      typeof candidate.get === 'function' &&
      typeof candidate.getAll === 'function' &&
      typeof candidate.has === 'function' &&
      typeof candidate.set === 'function'
    )
  } catch {
    return false
  }
}
