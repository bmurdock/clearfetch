import { ConfigError } from '../errors.js'
import type {
  PrimitiveQueryValue,
  QueryInput,
  QueryParams,
} from '../types.js'
import { serializeSearchParams } from './platform-values.js'

export function snapshotQueryInput(input: unknown): { query?: QueryParams; queryString: string } {
  const search = serializeSearchParams(input)
  if (search !== undefined) return { queryString: search }

  if (!isQueryParamsRecord(input)) {
    throw new ConfigError('`query` must be a record or URLSearchParams')
  }

  const query: QueryParams = {}
  const params = new URLSearchParams()
  for (const [key, raw] of Object.entries(input)) {
    const value = snapshotQueryValue(key, raw)
    Object.defineProperty(query, key, { enumerable: true, value })
    if (Array.isArray(value)) {
      Object.freeze(value)
      for (const item of value) {
        params.append(key, serializeScalarQueryValue(item))
      }
    } else if (value !== undefined) {
      params.append(key, serializeScalarQueryValue(value))
    }
  }
  return { query: Object.freeze(query), queryString: params.toString() }
}

export function serializeQueryParams(query?: QueryInput): string {
  return query === undefined ? '' : snapshotQueryInput(query).queryString
}

export function applyQueryString(url: URL, queryString: string): void {
  if (queryString === '') {
    return
  }

  const suffix = url.search === '' ? queryString : `&${queryString}`
  url.search += suffix
}

function serializeScalarQueryValue(value: PrimitiveQueryValue): string {
  if (value === null) {
    return 'null'
  }

  return String(value)
}

function isQueryParamsRecord(value: unknown): value is QueryParams {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  try {
    return Object.prototype.toString.call(value) === '[object Object]'
  } catch {
    return false
  }
}

function snapshotQueryValue(
  key: string,
  value: unknown,
): QueryParams[string] {
  if (value === undefined) {
    return undefined
  }

  if (Array.isArray(value)) {
    const snapshot: PrimitiveQueryValue[] = []
    for (const item of value) {
      validateQueryScalarValue(key, item)
      snapshot.push(item)
    }
    return snapshot
  }

  validateQueryScalarValue(key, value)
  return value
}

function validateQueryScalarValue(
  key: string,
  value: unknown,
): asserts value is PrimitiveQueryValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return
  }

  throw new ConfigError(
    `Unsupported query value for \`${key}\`; only string, number, boolean, null, arrays, and undefined are allowed`,
  )
}
