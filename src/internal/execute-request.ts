import {
  AbortRequestError,
  ConfigError,
  HttpClientError,
  HttpError,
  TimeoutError,
} from '../errors.js'
import type {
  AfterResponseContext,
  AfterResponseHook,
  ClientDefaults,
  ErrorContext,
  HttpClient,
  OnErrorHook,
  RequestMethod,
  RequestOptions,
  ResponseType,
} from '../types.js'
import {
  mergeClientDefaults,
  snapshotClientDefaults,
} from './client-defaults.js'
import { normalizeExecutionError } from './normalize-error.js'
import {
  buildRequestFromContext,
  createBeforeRequestContext,
  createBeforeRequestContextFromSnapshot,
  snapshotBeforeRequestContext,
  type BeforeRequestContextSnapshot,
  type ExecutionBeforeRequestContext,
} from './normalize-request.js'
import { mergeHooks, normalizeOnErrorHooks } from './hooks.js'
import { parseResponse } from './parse-response.js'
import {
  getEffectiveRetryAttempts,
  getRetryDelay,
  shouldRetryError,
  shouldRetryStatus,
} from './retry-policy.js'
import {
  createTimeoutController,
  observeAbortSignal,
  sleep,
} from './timeout-controller.js'

type FetchLike = typeof fetch

export async function executeRequest<T = unknown>(
  input: string | URL,
  defaults: ClientDefaults = {},
  options: RequestOptions = {},
  fetchImpl: FetchLike = fetch,
  method?: RequestMethod,
): Promise<T | Response | string | Blob | ArrayBuffer | undefined> {
  // Determine retry bounds from a normalized first pass, then rebuild the
  // full execution context per attempt so hook mutations do not leak across retries.
  let initialContext: ExecutionBeforeRequestContext | undefined
  let contextSnapshot: BeforeRequestContextSnapshot | undefined
  let maxAttempts: number
  let observers: OnErrorHook[] | undefined
  // Capture valid observers before other hook validation can fail. Never
  // re-read caller-owned hooks to report a later preparation failure.
  const resolveHooks = () => {
    const clientHooks = defaults.hooks
    observers = normalizeOnErrorHooks(clientHooks)
    const requestHooks = options.hooks
    observers = observers.concat(normalizeOnErrorHooks(requestHooks))
    return mergeHooks(clientHooks, requestHooks, observers)
  }
  try {
    initialContext = createBeforeRequestContext(input, defaults, options, 1, method, resolveHooks)
    maxAttempts = getEffectiveRetryAttempts(
      initialContext.normalizedOptions.method,
      initialContext.normalizedOptions.retry,
    )
    if (maxAttempts > 1) {
      contextSnapshot = snapshotBeforeRequestContext(initialContext)
    }
  } catch (error) {
    await runOnErrorHooks({
      input,
      error,
    }, observers ?? getInitialOnErrorHooks(defaults, options))
    throw error
  }

  let lastError: HttpClientError | undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let context: ExecutionBeforeRequestContext
    if (attempt === 1) {
      context = initialContext
    } else {
      try {
        if (contextSnapshot === undefined) {
          throw new ConfigError('Retry context snapshot is unavailable')
        }
        context = createBeforeRequestContextFromSnapshot(contextSnapshot, attempt)
      } catch (error) {
        await runOnErrorHooks({
          input,
          error,
        }, initialContext.normalizedOptions.hooks.onError)
        throw error
      }
    }

    try {
      try {
        await runBeforeRequestHooks(context)
      } catch (error) {
        const signal = context.normalizedOptions.signal
        const propagatedError = signal?.aborted === true
          ? new AbortRequestError(
              'Request was aborted',
              signal.reason !== undefined ? signal.reason : error,
            )
          : error
        await runOnErrorHooks({
          input,
          error: propagatedError,
          options: context.hookContext.options,
        }, context.normalizedOptions.hooks.onError)
        throw propagatedError
      }

      const afterResponseHooks = context.normalizedOptions.hooks.afterResponse
      let pendingResponse: Response | undefined
      const timeout = createTimeoutController(
        context.normalizedOptions.signal,
        context.normalizedOptions.timeout,
        // Cancel the original tee branch before native fetch aborts it. On
        // Node 22 the reverse order can leak an unhandled rejection.
        afterResponseHooks.length === 0 ? undefined : () => {
          if (pendingResponse !== undefined) cancelResponseBody(pendingResponse)
        },
      )

      try {
        let request: Request
        try {
          request = buildRequestFromContext(context, timeout.signal)
          timeout.retainRequest(request)
        } catch (error) {
          await runOnErrorHooks({
            input,
            error,
            options: context.hookContext.options,
          }, context.normalizedOptions.hooks.onError)
          throw error
        }

        const response = await fetchWithHandling({
          attempt,
          context,
          fetchImpl,
          input,
          request,
          timeout,
        })

        if (afterResponseHooks.length > 0) {
          pendingResponse = response
          try {
            await runAfterResponseHooks({
              input,
              request,
              response,
              options: context.hookContext.options,
            }, afterResponseHooks)
          } catch (error) {
            const propagatedError =
              normalizeAttemptAbort({
                context,
                error,
                request,
                timeout,
              }) ?? error
            abandonResponse(timeout, response)
            await runOnErrorHooks({
              input,
              error: propagatedError,
              options: context.hookContext.options,
              request,
              response,
            }, context.normalizedOptions.hooks.onError)
            throw propagatedError
          } finally {
            pendingResponse = undefined
          }

          const abortError = normalizeAttemptAbort({
            context,
            error: request.signal.reason,
            request,
            timeout,
          })
          if (abortError !== undefined) {
            abandonResponse(timeout, response)
            await runOnErrorHooks({
              input,
              error: abortError,
              options: context.hookContext.options,
              request,
              response,
            }, context.normalizedOptions.hooks.onError)
            throw abortError
          }
        }

        const result = await parseWithHandling<T>({
          attempt,
          context,
          input,
          request,
          response,
          timeout,
        })
        if (context.normalizedOptions.responseType === 'raw') {
          timeout.retainExternalAbort(response.body, request)
        }
        return result
      } catch (error) {
        if (error instanceof RetrySignal) {
          lastError = error.error
          continue
        }
        throw error
      } finally {
        timeout.cleanup()
      }
    } catch (error) {
      if (error instanceof HttpClientError) {
        lastError = error
      }
      throw error
    }
  }

  throw lastError ?? new ConfigError('Request execution ended without a result')
}

export function createClient(
  defaults: ClientDefaults = {},
): HttpClient<ResponseType> {
  // Snapshot defaults once so client behavior does not drift if caller-owned
  // objects are mutated after client creation.
  return createClientFromSnapshot(snapshotClientDefaults(defaults))
}

function createClientFromSnapshot(frozenDefaults: ClientDefaults): HttpClient<ResponseType> {
  return {
    request: <T = unknown>(input: string | URL, options?: RequestOptions) =>
      executeRequest<T>(input, frozenDefaults, options),
    get: createMethodCaller(frozenDefaults, 'GET'),
    post: createMethodCaller(frozenDefaults, 'POST'),
    put: createMethodCaller(frozenDefaults, 'PUT'),
    patch: createMethodCaller(frozenDefaults, 'PATCH'),
    delete: createMethodCaller(frozenDefaults, 'DELETE'),
    head: createMethodCaller(frozenDefaults, 'HEAD'),
    options: createMethodCaller(frozenDefaults, 'OPTIONS'),
    extend: (childDefaults: ClientDefaults) =>
      createClientFromSnapshot(mergeClientDefaults(frozenDefaults, childDefaults)),
  } as HttpClient<ResponseType>
}

function createMethodCaller(
  defaults: ClientDefaults,
  method: RequestMethod,
): HttpClient<ResponseType>['get'] {
  return <T = unknown>(
    input: string | URL,
    options: RequestOptions = {},
  ) => executeRequest<T>(input, defaults, options, fetch, method)
}

async function runBeforeRequestHooks(
  context: ExecutionBeforeRequestContext,
): Promise<void> {
  const signal = context.normalizedOptions.signal
  for (const hook of context.normalizedOptions.hooks.beforeRequest) {
    if (signal?.aborted === true) {
      throw signal.reason
    }
    const result = hook(context.hookContext)
    if (signal === undefined) {
      await result
    } else {
      await waitForResultOrAbort(Promise.resolve(result), signal)
    }
  }
  if (signal?.aborted === true) {
    throw signal.reason
  }
}

async function runAfterResponseHooks(
  context: AfterResponseContext,
  hooks: AfterResponseHook[],
): Promise<void> {
  for (const hook of hooks) {
    if (context.request.signal.aborted) {
      throw context.request.signal.reason
    }
    const hookResponse = context.response.clone()
    try {
      await waitForResultOrAbort(Promise.resolve(hook({
        ...context,
        response: hookResponse,
      })), context.request.signal)
    } finally {
      // Cancellation is initiated immediately but cannot be awaited here:
      // cloned response bodies share a tee with the original body, so the
      // cancellation promise may remain pending until the original settles.
      cancelResponseBody(hookResponse)
    }
  }
}

async function runOnErrorHooks(
  context: ErrorContext,
  hooks: OnErrorHook[],
): Promise<void> {
  for (const hook of hooks) {
    await hook(context)
  }
}

function getInitialOnErrorHooks(
  defaults: ClientDefaults,
  options: RequestOptions,
): OnErrorHook[] {
  const hooks: OnErrorHook[] = []
  for (const source of [defaults, options]) {
    try {
      hooks.push(...normalizeOnErrorHooks(source.hooks))
    } catch {
      // Recover each list independently so invalid request hooks cannot hide
      // valid client hooks or replace the original normalization failure.
    }
  }
  return hooks
}

class RetrySignal {
  readonly error: HttpClientError

  constructor(error: HttpClientError) {
    this.error = error
  }
}

async function waitForRetry(params: {
  attempt: number
  context: ExecutionBeforeRequestContext
}): Promise<void> {
  const { attempt, context } = params
  const externalSignal = context.normalizedOptions.signal

  try {
    await sleep(
      getRetryDelay(context.normalizedOptions.retry, attempt),
      externalSignal,
    )
  } catch (delayError) {
    throw normalizeExecutionError(
      externalSignal === undefined
        ? {
            error: delayError,
          }
        : {
            aborted: isRequestAbort(externalSignal, delayError),
            abortReason: externalSignal.reason,
            error: delayError,
          },
    )
  }
}

async function waitForRetryWithHandling(params: {
  attempt: number
  context: ExecutionBeforeRequestContext
  input: string | URL
  request: Request
  response?: Response
}): Promise<void> {
  const { attempt, context, input, request, response } = params

  try {
    await waitForRetry({ attempt, context })
  } catch (error) {
    const errorContext: ErrorContext = {
      input,
      error,
      options: context.hookContext.options,
      request,
    }

    if (response !== undefined) {
      errorContext.response = response
    }

    await runOnErrorHooks(errorContext, context.normalizedOptions.hooks.onError)
    throw error
  }
}

function isSignalAbortReason(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted && Object.is(error, signal.reason)
}

function isRequestAbort(signal: AbortSignal, error: unknown): boolean {
  return (
    isSignalAbortReason(signal, error) ||
    (signal.aborted && isAbortLikeError(error))
  )
}

function normalizeAttemptAbort(params: {
  context: ExecutionBeforeRequestContext
  error: unknown
  request: Request
  timeout: ReturnType<typeof createTimeoutController>
}): HttpClientError | undefined {
  const { context, error, request, timeout } = params
  if (!request.signal.aborted) {
    return undefined
  }

  if (
    context.normalizedOptions.timeout !== undefined &&
    timeout.didTimeout()
  ) {
    return new TimeoutError(context.normalizedOptions.timeout, error)
  }

  return new AbortRequestError(
    'Request was aborted',
    request.signal.reason !== undefined ? request.signal.reason : error,
  )
}

function isAbortLikeError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true
  }

  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

async function fetchWithHandling(params: {
  attempt: number
  context: ExecutionBeforeRequestContext
  fetchImpl: FetchLike
  input: string | URL
  request: Request
  timeout: ReturnType<typeof createTimeoutController>
}): Promise<Response> {
  const {
    attempt,
    context,
    fetchImpl,
    input,
    request,
    timeout,
  } = params

  try {
    return await fetchImpl(request)
  } catch (error) {
    // Native fetch may replace primitive abort reasons with a TypeError
    // (notably on Node 18). The composed signal establishes cancellation.
    const normalized = normalizeExecutionError(
      context.normalizedOptions.timeout !== undefined && timeout.didTimeout()
        ? {
            aborted: request.signal.aborted,
            abortReason: request.signal.reason,
            error,
            timeout: context.normalizedOptions.timeout,
          }
        : {
            aborted: request.signal.aborted,
            abortReason: request.signal.reason,
            error,
          },
    )

    if (
      shouldRetryError(
        normalized,
        context.normalizedOptions.method,
        context.normalizedOptions.retry,
        attempt,
      )
    ) {
      timeout.stopTimer()
      await waitForRetryWithHandling({
        attempt,
        context,
        input,
        request,
      })
      throw new RetrySignal(normalized)
    }

    const errorContext: ErrorContext = {
      input,
      error: normalized,
      options: context.hookContext.options,
      request,
    }

    const errorResponse =
      normalized instanceof HttpError ? normalized.response : undefined
    if (errorResponse !== undefined) {
      errorContext.response = errorResponse
    }

    await runOnErrorHooks(errorContext, context.normalizedOptions.hooks.onError)

    throw normalized
  }
}

async function parseWithHandling<T>(params: {
  attempt: number
  context: ExecutionBeforeRequestContext
  input: string | URL
  request: Request
  response: Response
  timeout: ReturnType<typeof createTimeoutController>
}): Promise<T | Response | string | Blob | ArrayBuffer | undefined> {
  const { attempt, context, input, request, response, timeout } = params

  if (
    !response.ok &&
    shouldRetryStatus(
      response,
      context.normalizedOptions.method,
      context.normalizedOptions.retry,
      attempt,
    )
  ) {
    abandonResponse(timeout, response)
    await waitForRetryWithHandling({
      attempt,
      context,
      input,
      request,
      response,
    })

    throw new RetrySignal(new HttpError({
      status: response.status,
      statusText: response.statusText,
      response,
      request,
    }))
  }

  try {
    return (await waitForResultOrAbort(
      parseResponse<T>({
        request,
        response,
        responseType: context.normalizedOptions.responseType,
        parseJson: context.normalizedOptions.parseJson,
      }),
      request.signal,
    )) as T | Response | string | Blob | ArrayBuffer | undefined
  } catch (error) {
    const normalized = normalizeExecutionError(
      context.normalizedOptions.timeout !== undefined && timeout.didTimeout()
        ? {
            aborted: isRequestAbort(request.signal, error),
            abortReason: request.signal.reason,
            error,
            timeout: context.normalizedOptions.timeout,
          }
        : {
            aborted: isRequestAbort(request.signal, error),
            abortReason: request.signal.reason,
            error,
          },
    )

    if (
      shouldRetryError(
        normalized,
        context.normalizedOptions.method,
        context.normalizedOptions.retry,
        attempt,
      )
    ) {
      timeout.stopTimer()
      await waitForRetryWithHandling({
        attempt,
        context,
        input,
        request,
        response,
      })
      throw new RetrySignal(normalized)
    }

    const errorContext: ErrorContext = {
      input,
      error: normalized,
      options: context.hookContext.options,
      request,
      response: normalized instanceof HttpError ? normalized.response : response,
    }

    await runOnErrorHooks(errorContext, context.normalizedOptions.hooks.onError)

    throw normalized
  }
}

function waitForResultOrAbort<T>(
  promise: Promise<T>,
  sourceSignal: AbortSignal,
): Promise<T> {
  const signal = observeAbortSignal(sourceSignal)
  if (signal.aborted) {
    // The operation can abort synchronously before returning its promise.
    // Observe a later rejection even when cancellation has already won.
    void promise.catch(() => undefined)
    return Promise.reject(
      signal.reason ?? new DOMException('Request was aborted', 'AbortError'),
    )
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) {
        return
      }
      settled = true
      reject(
        signal.reason ?? new DOMException('Request was aborted', 'AbortError'),
      )
    }

    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function abandonResponse(
  timeout: ReturnType<typeof createTimeoutController>,
  response: Response,
): void {
  if (!response.bodyUsed) cancelResponseBody(response)
  timeout.abort(new DOMException('Response body abandoned', 'AbortError'))
}

function cancelResponseBody(response: Response): void {
  if (response.body === null) {
    return
  }

  void response.body.cancel().catch(() => undefined)
}
