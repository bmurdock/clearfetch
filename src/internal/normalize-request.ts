import type { NormalizedRequestOptions } from './normalized-request-options.js'
import { ConfigError } from '../errors.js'
import type {
  BeforeRequestContext,
  ClientDefaults,
  Hooks,
  QueryInput,
  RequestMethod,
  RequestOptions,
  ResponseType,
} from '../types.js'
import { mergeHooks } from './hooks.js'
import { createHookRequestOptions } from './hook-options.js'
import {
  copyEncodedForm,
  isReadableStream,
  isSearchParamsBody,
  snapshotRequestBody,
} from './platform-values.js'
import {
  applyQueryString,
  serializeQueryParams,
  snapshotQueryInput,
} from './query-params.js'
import {
  getEffectiveRetryAttempts,
  REQUEST_METHODS,
  normalizeRetry,
} from './retry-policy.js'
import { canForwardSensitiveHeaders, removeSensitiveHeaders } from './sensitive-headers.js'
import { MAX_TIMER_DELAY_MS } from './timeout-controller.js'

const RESPONSE_TYPES = new Set<ResponseType>([
  'json',
  'text',
  'blob',
  'arrayBuffer',
  'raw',
])

const DEFAULT_PARSE_JSON = (text: string): unknown => JSON.parse(text)

export interface ExecutionBeforeRequestContext {
  readonly baseOrigin: string | undefined
  readonly hookContext: BeforeRequestContext
  readonly normalizedOptions: NormalizedRequestOptions
}

export interface BeforeRequestContextSnapshot {
  baseOrigin: string | undefined
  input: string | URL
  url: URL
  options: NormalizedRequestOptions
}

export function createBeforeRequestContext(
  input: string | URL,
  defaults: ClientDefaults = {},
  options: RequestOptions = {},
  attempt = 1,
  method?: RequestMethod,
  resolveHooks?: () => Required<Hooks>,
): ExecutionBeforeRequestContext {
  const normalized = normalizeRequestOptions(defaults, options, method, resolveHooks)
  const base = parseBaseURL(defaults.baseURL)
  const url = resolveRequestURLWithQueryString(input, base, normalized.queryString ?? '')
  const resolvedBody = resolveRequestBody(normalized)
  const maxAttempts = getEffectiveRetryAttempts(
    normalized.method,
    normalized.retry,
  )
  validateRetryableBody(resolvedBody, maxAttempts)
  delete normalized.json
  if (resolvedBody !== undefined) {
    // Without hooks or retries the native Request captures the body before
    // execution yields. URLSearchParams use native extraction before the first hook.
    const needsSnapshot = maxAttempts > 1 || normalized.hooks.beforeRequest.length > 0
    normalized.body = needsSnapshot && !isSearchParamsBody(resolvedBody)
      ? snapshotRequestBody(resolvedBody)
      : resolvedBody
  }

  return createExecutionBeforeRequestContext({
    attempt,
    baseOrigin: base?.origin,
    input,
    normalized,
    url,
  })
}

export function snapshotBeforeRequestContext(
  context: ExecutionBeforeRequestContext,
): BeforeRequestContextSnapshot {
  const { hookContext } = context
  return {
    baseOrigin: context.baseOrigin,
    input: cloneRequestInput(hookContext.input),
    url: new URL(hookContext.url),
    options: cloneNormalizedRequestOptions(context.normalizedOptions),
  }
}

export function createBeforeRequestContextFromSnapshot(
  snapshot: BeforeRequestContextSnapshot,
  attempt: number,
): ExecutionBeforeRequestContext {
  return createExecutionBeforeRequestContext({
    attempt,
    baseOrigin: snapshot.baseOrigin,
    input: cloneRequestInput(snapshot.input),
    normalized: cloneNormalizedRequestOptions(snapshot.options),
    url: new URL(snapshot.url),
  })
}

// Share the per-attempt URL and headers, but copy a mutable payload only if
// this hook inspects it. The prepared body can then be reused across retries.
export function createBeforeRequestHookView(
  context: BeforeRequestContext,
  encodedForm?: string,
): BeforeRequestContext {
  const { body } = context
  if (body === undefined || body === null) return context
  if (encodedForm === undefined && (typeof body !== 'object' || isReadableStream(body))) {
    return context
  }

  let inspectionBody: BodyInit | null | undefined
  return {
    input: context.input,
    get url() { return context.url },
    set url(value) { context.url = value },
    get headers() { return context.headers },
    set headers(value) { context.headers = value },
    get options() { return context.options },
    get body() {
      return inspectionBody ??= encodedForm === undefined
        ? snapshotRequestBody(body)
        : copyEncodedForm(encodedForm)
    },
  }
}

function createExecutionBeforeRequestContext(params: {
  attempt: number
  baseOrigin: string | undefined
  input: string | URL
  normalized: NormalizedRequestOptions
  url: URL
}): ExecutionBeforeRequestContext {
  const { attempt, baseOrigin, input, normalized, url } = params
  const maxAttempts = getEffectiveRetryAttempts(
    normalized.method,
    normalized.retry,
  )
  const optionsView = createHookRequestOptions(normalized, {
    attempt,
    maxAttempts,
  })

  const hookContext: BeforeRequestContext = {
    input,
    url,
    headers: normalized.headers,
    options: optionsView,
  }

  Object.defineProperty(hookContext, 'body', {
    configurable: false,
    enumerable: normalized.body !== undefined,
    value: normalized.body,
    writable: false,
  })

  Object.defineProperty(hookContext, 'options', {
    configurable: false,
    enumerable: true,
    value: optionsView,
    writable: false,
  })

  return Object.freeze({
    baseOrigin,
    hookContext,
    normalizedOptions: normalized,
  })
}

function cloneNormalizedRequestOptions(
  options: NormalizedRequestOptions,
): NormalizedRequestOptions {
  const snapshot: NormalizedRequestOptions = {
    method: options.method,
    redirect: options.redirect,
    headers: new Headers(options.headers),
    responseType: options.responseType,
    retry:
      options.retry === false
        ? false
        : {
            ...options.retry,
            retryOnStatuses: [...options.retry.retryOnStatuses],
            retryOnMethods: [...options.retry.retryOnMethods],
          },
    hooks: {
      beforeRequest: [...options.hooks.beforeRequest],
      afterResponse: [...options.hooks.afterResponse],
      onError: [...options.hooks.onError],
    },
    parseJson: options.parseJson,
  }

  if (options.query !== undefined) {
    snapshot.query = options.query
  }
  if (options.queryString !== undefined) {
    snapshot.queryString = options.queryString
  }

  if (options.body !== undefined) {
    snapshot.body = options.body
  }

  if (options.timeout !== undefined) {
    snapshot.timeout = options.timeout
  }

  if (options.signal !== undefined) {
    snapshot.signal = options.signal
  }

  return snapshot
}

function cloneRequestInput(input: string | URL): string | URL {
  return typeof input === 'string' ? input : new URL(String(input))
}

export function buildRequestFromContext(
  context: ExecutionBeforeRequestContext,
  signal?: AbortSignal,
): Request {
  const { baseOrigin, hookContext, normalizedOptions } = context

  const requestURL = normalizeBeforeRequestURL(hookContext.url)
  let headers = hookContext.headers
  if (!canForwardSensitiveHeaders(baseOrigin, requestURL.origin)) {
    headers = createHeaders(headers)
    removeSensitiveHeaders(headers)
  }

  const init: RequestInit = {
    method: normalizedOptions.method,
    redirect: normalizedOptions.redirect,
    headers,
  }

  if (normalizedOptions.body !== undefined) {
    init.body = normalizedOptions.body
    if (isReadableStream(normalizedOptions.body)) {
      Object.assign(init, { duplex: 'half' as const })
    }
  }

  if (signal !== undefined) {
    init.signal = signal
  } else if (normalizedOptions.signal !== undefined) {
    init.signal = normalizedOptions.signal
  }

  return new Request(requestURL, init)
}

export function normalizeRequestOptions(
  defaults: ClientDefaults = {},
  options: RequestOptions = {},
  helperMethod?: RequestMethod,
  resolveHooks?: () => Required<Hooks>,
): NormalizedRequestOptions {
  validateOptionsContainer(defaults, 'defaults')
  validateOptionsContainer(options, 'options')

  const rawMethod = helperMethod ?? options.method
  const method = normalizeMethod(rawMethod === undefined ? 'GET' : rawMethod)
  const { redirect = defaults.redirect } = options
  const { timeout: requestTimeout = defaults.timeout } = options
  const timeout = normalizeTimeout(requestTimeout)
  const { responseType: mode = defaults.responseType } = options
  const responseType = normalizeResponseType(mode === undefined ? 'json' : mode)
  const retry = normalizeRetry(defaults.retry, options.retry)
  const hooks = resolveHooks ? resolveHooks() : mergeHooks(defaults.hooks, options.hooks)
  const { parseJson: parser = defaults.parseJson } = options
  const parseJson = normalizeParseJson(parser === undefined ? DEFAULT_PARSE_JSON : parser)
  const headers = mergeHeaders(defaults.headers, options.headers)
  const signal = normalizeAbortSignal(options.signal)

  const hasJson = 'json' in options
  const body = options.body

  if (body !== undefined && hasJson) {
    throw new ConfigError('`body` and `json` cannot both be provided')
  }

  if (
    (method === 'GET' || method === 'HEAD') &&
    (body !== undefined || hasJson)
  ) {
    throw new ConfigError(`\`${method}\` requests cannot include a request body`)
  }

  if (!REQUEST_METHODS.has(method)) {
    throw new ConfigError(`Unsupported request method: ${method}`)
  }

  const normalized: NormalizedRequestOptions = {
    method,
    redirect: normalizeRedirect(redirect),
    headers,
    responseType,
    retry,
    hooks,
    parseJson,
  }

  const query = options.query
  if (query !== undefined) {
    const prepared = snapshotQueryInput(query)
    if (prepared.query !== undefined) normalized.query = prepared.query
    if (prepared.queryString !== '') normalized.queryString = prepared.queryString
  }

  if (body !== undefined) {
    normalized.body = body
  }

  if (hasJson) {
    normalized.json = options.json
  }

  if (timeout !== undefined) {
    normalized.timeout = timeout
  }

  if (signal !== undefined) {
    normalized.signal = signal
  }

  return normalized
}

function normalizeAbortSignal(signal: unknown): AbortSignal | undefined {
  if (signal === undefined) {
    return undefined
  }

  const message = '`signal` must be an AbortSignal'
  if (
    typeof AbortSignal === 'undefined' ||
    typeof signal !== 'object' ||
    signal === null
  ) {
    throw new ConfigError(message)
  }

  try {
    const abortedGetter = Object.getOwnPropertyDescriptor(
      AbortSignal.prototype,
      'aborted',
    )?.get

    if (abortedGetter === undefined) {
      if (!(signal instanceof AbortSignal)) {
        throw new TypeError(message)
      }
    } else {
      abortedGetter.call(signal)
    }

    const candidate = signal as AbortSignal
    if (
      typeof candidate.addEventListener !== 'function' ||
      typeof candidate.removeEventListener !== 'function'
    ) {
      throw new TypeError(message)
    }

    return candidate
  } catch (cause) {
    throw new ConfigError(message, cause)
  }
}

export function resolveRequestURL(
  input: string | URL,
  baseURL?: string | URL,
  query?: QueryInput,
): URL {
  return resolveRequestURLWithQueryString(
    input,
    parseBaseURL(baseURL),
    serializeQueryParams(query),
  )
}

function resolveRequestURLWithQueryString(
  input: string | URL,
  base: URL | undefined,
  queryString: string,
): URL {
  const url = typeof input === 'string'
    ? resolveInputURL(input, base)
    : toAbsoluteURL(input, 'Request input must be a string or URL')

  applyQueryString(url, queryString)
  return url
}

function parseBaseURL(baseURL: string | URL | undefined): URL | undefined {
  return baseURL === undefined ? undefined : toAbsoluteURL(baseURL, 'Invalid base URL')
}

export { serializeQueryParams } from './query-params.js'

function mergeHeaders(
  defaultHeaders?: HeadersInit,
  requestHeaders?: HeadersInit,
): Headers {
  const headers = createHeaders(defaultHeaders)

  if (requestHeaders !== undefined) {
    if (requestHeaders === null) {
      throw new ConfigError('`headers` must not be null')
    }
    const overrideHeaders = createHeaders(requestHeaders)

    for (const [key, value] of overrideHeaders.entries()) {
      headers.set(key, value)
    }
  }

  return headers
}

function createHeaders(headers?: HeadersInit): Headers {
  try {
    return new Headers(headers)
  } catch (cause) {
    if (cause instanceof TypeError) {
      throw new ConfigError(
        '`headers` must contain valid header names and values',
        cause,
      )
    }
    throw cause
  }
}

function validateOptionsContainer(
  value: unknown,
  name: 'defaults' | 'options',
): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ConfigError(`\`${name}\` must be an object`)
  }
}

function normalizeMethod(method: unknown): RequestMethod {
  if (typeof method !== 'string') {
    throw new ConfigError('`method` must be a string')
  }

  return method.toUpperCase() as RequestMethod
}

export function normalizeRedirect(value: unknown): NormalizedRequestOptions['redirect'] {
  if (value === undefined) return 'follow'
  if (value === 'follow' || value === 'error') return value
  throw new ConfigError('`redirect` must be "follow" or "error"')
}

export function normalizeTimeout(timeout?: number): number | undefined {
  if (timeout === undefined) {
    return undefined
  }

  if (!Number.isFinite(timeout) || timeout < 0) {
    throw new ConfigError('`timeout` must be a non-negative finite number')
  }

  if (timeout > MAX_TIMER_DELAY_MS) {
    throw new ConfigError(
      `\`timeout\` must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }

  return timeout
}

function normalizeBeforeRequestURL(value: unknown): URL {
  try {
    return new URL(URL.prototype.toString.call(value as URL))
  } catch (cause) {
    throw new ConfigError(
      'beforeRequest URL overrides must be absolute URLs',
      cause,
    )
  }
}

export function normalizeResponseType(responseType: unknown): NormalizedRequestOptions['responseType'] {
  if (
    typeof responseType !== 'string' ||
    !RESPONSE_TYPES.has(responseType as ResponseType)
  ) {
    throw new ConfigError(`Unsupported responseType: ${String(responseType)}`)
  }

  return responseType as NormalizedRequestOptions['responseType']
}

export function normalizeParseJson(
  parseJson: unknown,
): NormalizedRequestOptions['parseJson'] {
  if (typeof parseJson !== 'function') {
    throw new ConfigError('`parseJson` must be a function')
  }

  return parseJson as NormalizedRequestOptions['parseJson']
}

function resolveInputURL(input: string, base?: URL): URL {
  // Scheme-bearing inputs must be tried independently of the base. Ordinary
  // relative paths can go straight to the platform resolver without throwing.
  if (base === undefined || input.includes(':')) {
    try {
      return new URL(input)
    } catch {
      if (base === undefined) {
        throw new ConfigError('Relative request inputs require `baseURL`')
      }
    }
  }

  try {
    return new URL(input, base)
  } catch (cause) {
    throw new ConfigError('Invalid request URL', cause)
  }
}

export function toAbsoluteURL(value: string | URL, message: string): URL {
  try {
    // Validate the native brand across realms before URL can coerce an
    // arbitrary JavaScript value. Keep normal URL subclass serialization.
    if (typeof value !== 'string') URL.prototype.toString.call(value)
    return new URL(value)
  } catch (cause) {
    throw new ConfigError(message, cause)
  }
}

function resolveRequestBody(
  options: Pick<NormalizedRequestOptions, 'body' | 'headers' | 'json'>,
): BodyInit | null | undefined {
  if (!Object.hasOwn(options, 'json')) {
    return options.body
  }

  if (!options.headers.has('Content-Type')) {
    options.headers.set('Content-Type', 'application/json')
  }

  try {
    const body = JSON.stringify(options.json)
    if (body === undefined) {
      throw new ConfigError('`json` must serialize to a JSON value')
    }
    return body
  } catch (cause) {
    if (cause instanceof ConfigError) {
      throw cause
    }
    if (cause instanceof TypeError) {
      throw new ConfigError('`json` must serialize to a JSON value', cause)
    }
    throw cause
  }
}

function validateRetryableBody(
  body: BodyInit | null | undefined,
  maxAttempts: number,
): void {
  if (maxAttempts === 1 || body === undefined || body === null) {
    return
  }

  if (
    isReadableStream(body)
  ) {
    throw new ConfigError(
      'Retry is not supported for streaming request bodies',
    )
  }
}
