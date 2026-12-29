/**
 * Supported HTTP methods for the public request surface.
 */
export type RequestMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS'

/**
 * Supported response parsing modes.
 *
 * `json` is the default mode. `raw` returns the native `Response`.
 */
export type ResponseType =
  | 'json'
  | 'text'
  | 'blob'
  | 'arrayBuffer'
  | 'raw'

export type PrimitiveQueryValue = string | number | boolean | null

export type QueryValue =
  | PrimitiveQueryValue
  | PrimitiveQueryValue[]
  | undefined

export type QueryParams = Record<string, QueryValue>

export type QueryInput = QueryParams | URLSearchParams

/** Native Fetch behavior. 'error' rejects all redirects, including same-origin ones. */
export type RedirectMode = 'follow' | 'error'

// Node provides Fetch through RequestInit without the DOM-only HeadersInit
// and BodyInit globals. Keep the browser's binary view constraints and exclude
// Node-specific iterables, which cannot be snapshotted as replayable data.
export type HeaderInput = NonNullable<RequestInit['headers']>
type RawBody =
  | string
  | Blob
  | FormData
  | URLSearchParams
  | ReadableStream
  | Extract<RequestInit['body'], ArrayBuffer | ArrayBufferView>

export interface RedactHeadersOptions {
  /** Additional names to redact alongside the built-in sensitive headers. */
  headerNames?: readonly string[]
  replacement?: string
}

/**
 * Conservative retry configuration.
 *
 * Retries are opt-in and intended for bounded, explicit use.
 */
export interface RetryOptions {
  attempts?: number
  backoffMs?: number
  maxBackoffMs?: number
  multiplier?: number
  retryOnStatuses?: number[]
  retryOnMethods?: RequestMethod[]
}

/**
 * Per-request configuration for `request()` and client method calls.
 */
export type BodyCapableRequestMethod = Exclude<RequestMethod, 'GET' | 'HEAD'>

export interface RequestOptionsBase {
  headers?: HeaderInput
  query?: QueryInput
  /** Defaults to 'follow'. Use 'error' to prevent forwarding to a redirect target. */
  redirect?: RedirectMode
  timeout?: number
  signal?: AbortSignal
  responseType?: ResponseType
  retry?: false | RetryOptions
  hooks?: Hooks
  parseJson?: (text: string) => unknown | PromiseLike<unknown>
}

export type BodylessRequestOptions = RequestOptionsBase & {
  method?: 'GET' | 'HEAD'
  body?: never
  json?: never
}

export type BodyCapableRequestWithoutBody = RequestOptionsBase & {
  method?: BodyCapableRequestMethod
  body?: never
  json?: never
}

export type RawBodyRequestOptions = RequestOptionsBase & {
  method: BodyCapableRequestMethod
  body: RawBody | null
  json?: never
}

export type JsonBodyRequestOptions = RequestOptionsBase & {
  method: BodyCapableRequestMethod
  body?: never
  json: unknown
}

export type RequestOptions =
  | BodylessRequestOptions
  | BodyCapableRequestWithoutBody
  | RawBodyRequestOptions
  | JsonBodyRequestOptions

export type ClientMethodOptions =
  | (RequestOptionsBase & { body?: never; json?: never })
  | (RequestOptionsBase & { body: RawBody | null; json?: never })
  | (RequestOptionsBase & { body?: never; json: unknown })

/**
 * Shared defaults captured by a client created with `createClient()`.
 */
export interface ClientDefaults {
  baseURL?: string | URL
  headers?: HeaderInput
  /** Defaults to 'follow'. Use 'error' to reject redirects for this client. */
  redirect?: RedirectMode
  timeout?: number
  responseType?: ResponseType
  retry?: false | RetryOptions
  hooks?: Hooks
  parseJson?: (text: string) => unknown | PromiseLike<unknown>
}

/**
 * Read-only retry metadata exposed to hooks.
 */
export interface HookRetryOptions {
  readonly attempts: number
  readonly backoffMs: number
  readonly maxBackoffMs: number
  readonly multiplier: number
  readonly retryOnStatuses: readonly number[]
  readonly retryOnMethods: readonly RequestMethod[]
}

/**
 * Read-only normalized request metadata exposed to hooks.
 *
 * Hooks may inspect these values, but they are not a supported mutation surface.
 */
export interface HookRequestOptions {
  readonly method: RequestMethod
  /** Effective policy, including the native 'follow' default. */
  readonly redirect?: RedirectMode
  readonly attempt: number
  readonly maxAttempts: number
  readonly query?: Readonly<Record<string, PrimitiveQueryValue | readonly PrimitiveQueryValue[] | undefined>>
  readonly queryString?: string
  readonly timeout?: number
  readonly signal?: AbortSignal
  readonly responseType: ResponseType
  readonly retry: false | HookRetryOptions
  readonly parseJson: (text: string) => unknown | PromiseLike<unknown>
}

/**
 * Context passed to `beforeRequest` hooks.
 *
 * Hooks may mutate `headers` and may replace `url` with a final absolute URL.
 * Other request metadata is exposed through `options` as read-only state.
 */
export interface BeforeRequestContext {
  input: string | URL
  url: URL
  headers: Headers
  /**
   * Prepared payload for inspection, including serialized JSON. Each hook
   * reads its own copy of mutable replayable data. Do not read, lock, or
   * cancel a native upload stream here. Omitted and null bodies stay distinct.
   */
  readonly body?: RawBody | null
  readonly options: HookRequestOptions
}

/**
 * Context passed to `afterResponse` hooks.
 *
 * Each hook receives its own response clone. Await body reads inside the hook.
 * For partial reads, release the reader lock and let clearfetch cancel the clone.
 * Awaiting cancellation can block until the original stream is consumed.
 */
export interface AfterResponseContext {
  input: string | URL
  request: Request
  response: Response
  readonly options: HookRequestOptions
}

/**
 * Context passed to `onError` hooks.
 *
 * Transport, HTTP, timeout, abort, and parse failures are normalized before
 * this hook runs. Each observer receives its own shallow context. Treat the
 * original error, request, and response as shared, observational values.
 * Preparation failures (including retry snapshots and rebuilds)
 * and request-construction failures are exposed as thrown. A hook failure is
 * exposed as thrown unless cancellation wins while the hook is running.
 */
export interface ErrorContext {
  input: string | URL
  request?: Request
  response?: Response
  error: unknown
  readonly options?: HookRequestOptions
}

export type BeforeRequestHook = (
  context: BeforeRequestContext,
) => void | Promise<void>

export type AfterResponseHook = (
  context: AfterResponseContext,
) => void | Promise<void>

export type OnErrorHook = (
  context: ErrorContext,
) => void | Promise<void>

/**
 * Lifecycle hook configuration.
 *
 * Client-level hooks run before request-level hooks.
 */
export interface Hooks {
  beforeRequest?: BeforeRequestHook[]
  afterResponse?: AfterResponseHook[]
  onError?: OnErrorHook[]
}

/**
 * Reusable client API produced by `createClient()`.
 * The default mode is covariant so a dynamic mode cannot be narrowed to JSON.
 */
export interface HttpClient<out DefaultResponseType extends ResponseType = 'json'> {
  request: ClientResponseMethod<RequestOptions, DefaultResponseType>

  get: ClientResponseMethod<BodylessClientMethodOptions, DefaultResponseType>

  post: ClientResponseMethod<ClientMethodOptions, DefaultResponseType>

  put: ClientResponseMethod<ClientMethodOptions, DefaultResponseType>

  patch: ClientResponseMethod<ClientMethodOptions, DefaultResponseType>

  delete: ClientResponseMethod<ClientMethodOptions, DefaultResponseType>

  head: ClientResponseMethod<BodylessClientMethodOptions, DefaultResponseType>

  options: ClientResponseMethod<ClientMethodOptions, DefaultResponseType>

  extend<ChildResponseType extends ResponseType>(
    defaults: Omit<ClientDefaults, 'responseType'> & {
      responseType: ChildResponseType
    },
  ): HttpClient<ChildResponseType>

  extend(
    defaults: Omit<ClientDefaults, 'responseType'> & {
      responseType?: never
    },
  ): HttpClient<DefaultResponseType>

  extend(defaults: ClientDefaults): HttpClient<ResponseType>
}

type ResponseResult<T, ResponseMode extends ResponseType> =
  ResponseMode extends 'json'
    ? T | undefined
    : ResponseMode extends 'text'
      ? string
      : ResponseMode extends 'blob'
        ? Blob
        : ResponseMode extends 'arrayBuffer'
          ? ArrayBuffer
          : Response

type BodylessClientMethodOptions = RequestOptionsBase & {
  body?: never
  json?: never
}

type ClientResponseMethod<
  Options,
  out DefaultResponseType extends ResponseType,
> = {
  <T = unknown>(
    input: string | URL,
    options?: Options & { responseType?: never },
  ): Promise<ResponseResult<T, DefaultResponseType>>

  <T = unknown>(
    input: string | URL,
    options: Options & { responseType: 'json' },
  ): Promise<T | undefined>

  (
    input: string | URL,
    options: Options & { responseType: 'text' },
  ): Promise<string>

  (
    input: string | URL,
    options: Options & { responseType: 'blob' },
  ): Promise<Blob>

  (
    input: string | URL,
    options: Options & { responseType: 'arrayBuffer' },
  ): Promise<ArrayBuffer>

  (
    input: string | URL,
    options: Options & { responseType: 'raw' },
  ): Promise<Response>

  <T = unknown>(
    input: string | URL,
    options?: Options,
  ): Promise<ResponseResult<T, ResponseType>>
}
