import { ConfigError } from '../errors.js'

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

  return body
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
  if (
    typeof ReadableStream === 'undefined' ||
    typeof value !== 'object' ||
    value === null ||
    Object.prototype.toString.call(value) !== '[object ReadableStream]'
  ) {
    return false
  }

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

function snapshotFormData(body: BodyInit): FormData | undefined {
  if (typeof FormData === 'undefined') {
    return undefined
  }

  const entries = getFormDataEntries(body)
  if (entries === undefined) {
    return undefined
  }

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
        'Retry is not supported for FormData files that cannot be cloned safely',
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

function getFormDataEntries(
  body: BodyInit,
): IterableIterator<[string, FormDataEntryValue]> | undefined {
  try {
    return FormData.prototype.entries.call(body as FormData)
  } catch {
    // Some browser-like runtimes implement each realm with a distinct class
    // whose platform brand cannot be checked by the current realm's intrinsic.
  }

  if (!hasFormDataShape(body)) {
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
