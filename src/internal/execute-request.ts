import {
  AbortRequestError,
  ConfigError,
  HttpError,
} from '../errors.js'
import type {
  AfterResponseContext,
  AfterResponseHook,
  ClientDefaults,
  ErrorContext,
  OnErrorHook,
  RequestMethod,
  RequestOptions,
  ResponseType,
} from '../types.js'
import { isRequestAbort, normalizeExecutionError } from './normalize-error.js'
import {
  buildRequestFromContext,
  createBeforeRequestContext,
  createBeforeRequestContextFromSnapshot,
  createBeforeRequestHookView,
  snapshotBeforeRequestContext,
  type BeforeRequestContextSnapshot,
  type ExecutionBeforeRequestContext,
} from './normalize-request.js'
import { mergeHooks, normalizeOnErrorHooks } from './hooks.js'
import { parseResponse } from './parse-response.js'
import { copyEncodedForm, isSearchParamsBody } from './platform-values.js'
import {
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
type AttemptTimeout = ReturnType<typeof createTimeoutController>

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
  let encodedForm: string | undefined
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
    if (initialContext.hookContext.options.maxAttempts > 1) {
      contextSnapshot = snapshotBeforeRequestContext(initialContext)
    }
  } catch (error) {
    await runOnErrorHooks({
      input,
      error,
    }, observers ?? getInitialOnErrorHooks(defaults, options))
    throw error
  }

  const { maxAttempts } = initialContext.hookContext.options
  const { hooks, method: verb, retry, signal, timeout: timeoutMs } = initialContext.normalizedOptions
  const hasBeforeHooks = hooks.beforeRequest.length > 0
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let context: ExecutionBeforeRequestContext | undefined
    let request: Request | undefined
    let response: Response | undefined
    let timeout: AttemptTimeout | undefined

    try {
      context = attempt === 1 || contextSnapshot === undefined
        ? initialContext
        : createBeforeRequestContextFromSnapshot(contextSnapshot, attempt)
      const { options: metadata } = context.hookContext
      try {
        const { body } = context.normalizedOptions
        if (
          attempt === 1 && (hasBeforeHooks || maxAttempts > 1) &&
          !signal?.aborted && isSearchParamsBody(body)
        ) {
          // Native extraction starts synchronously, after retry inputs are saved.
          // Response.text() would strip a leading UTF-8 byte order mark.
          const extracted = new Response(body)
          const bytes = await extracted.arrayBuffer()
          encodedForm = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
          // A browser may extract a proxied form as plain text.
          const captured = extracted.headers.get('content-type')?.startsWith('text/plain')
            ? encodedForm
            : copyEncodedForm(encodedForm)
          context.normalizedOptions.body = captured
          if (contextSnapshot) contextSnapshot.options.body = captured
        }
        // Without hooks the native Request can capture the body before we yield.
        if (hasBeforeHooks || signal?.aborted) {
          await runBeforeRequestHooks(context, encodedForm)
        }
      } catch (error) {
        if (!signal?.aborted) throw error
        throw new AbortRequestError(
          'Request was aborted',
          signal.reason !== undefined ? signal.reason : error,
        )
      }

      // Cancel the original tee branch before native fetch aborts it. On
      // Node 22 the reverse order can leak an unhandled rejection.
      let pendingResponse: Response | undefined
      timeout = createTimeoutController(signal, timeoutMs, hooks.afterResponse.length === 0
        ? undefined
        : () => { if (pendingResponse !== undefined) cancelResponseBody(pendingResponse) })
      request = buildRequestFromContext(context, timeout.signal)
      timeout.retainRequest(request)

      try {
        response = await fetchImpl(request)
      } catch (cause) {
        const error = normalizeAttemptError(cause, request, timeout, timeoutMs)
        if (!shouldRetryError(error, verb, retry, attempt)) {
          if (error instanceof HttpError) response = error.response
          throw error
        }
        await waitForRetry(context, timeout, attempt)
        continue
      }

      if (hooks.afterResponse.length > 0) {
        pendingResponse = response
        try {
          await runAfterResponseHooks({ input, request, response, options: metadata }, hooks.afterResponse)
          if (request.signal.aborted) throw request.signal.reason
        } catch (cause) {
          const error = request.signal.aborted
            ? normalizeAttemptError(cause, request, timeout, timeoutMs)
            : cause
          abandonResponse(timeout, response)
          throw error
        } finally {
          pendingResponse = undefined
        }
      }

      if (!response.ok && shouldRetryStatus(response, verb, retry, attempt)) {
        abandonResponse(timeout, response)
        await waitForRetry(context, timeout, attempt)
        continue
      }

      const { responseType, parseJson } = context.normalizedOptions
      let result
      try {
        result = await waitForResultOrAbort(
          parseResponse<T>({ request, response, responseType, parseJson }),
          request.signal,
        )
      } catch (cause) {
        const error = normalizeAttemptError(cause, request, timeout, timeoutMs, isRequestAbort(request.signal, cause))
        if (!shouldRetryError(error, verb, retry, attempt)) {
          if (error instanceof HttpError) response = error.response
          throw error
        }
        await waitForRetry(context, timeout, attempt)
        continue
      }
      if (responseType === 'raw') timeout.retainExternalAbort(response.body, request)
      return result as T | Response | string | Blob | ArrayBuffer | undefined
    } catch (error) {
      const failure: ErrorContext = context === undefined
        ? { input, error }
        : { input, error, options: context.hookContext.options }
      if (request !== undefined) failure.request = request
      if (response !== undefined) failure.response = response
      await runOnErrorHooks(failure, hooks.onError)
      throw error
    } finally {
      timeout?.cleanup()
    }
  }

  throw new ConfigError('Request execution ended without a result')
}

async function runBeforeRequestHooks(
  context: ExecutionBeforeRequestContext,
  encodedForm: string | undefined,
): Promise<void> {
  const { hooks, signal } = context.normalizedOptions
  for (const hook of hooks.beforeRequest) {
    if (signal?.aborted === true) {
      throw signal.reason
    }
    const result = hook(createBeforeRequestHookView(context.hookContext, encodedForm))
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
    // Isolate field assignments while preserving the original error and native objects.
    await hook({ ...context })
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

async function waitForRetry(
  context: ExecutionBeforeRequestContext,
  timeout: AttemptTimeout,
  attempt: number,
): Promise<void> {
  timeout.stopTimer()
  const { retry, signal } = context.normalizedOptions
  try {
    await sleep(getRetryDelay(retry, attempt), signal)
  } catch (error) {
    throw normalizeExecutionError({
      error,
      aborted: signal !== undefined && isRequestAbort(signal, error),
      abortReason: signal?.reason,
    })
  }
}

function normalizeAttemptError(
  error: unknown,
  request: Request,
  timeout: AttemptTimeout,
  timeoutMs: number | undefined,
  // Native fetch may replace primitive abort reasons with a TypeError on Node 18.
  aborted = request.signal.aborted,
) {
  return normalizeExecutionError({
    error,
    aborted,
    abortReason: request.signal.reason,
    ...(timeoutMs !== undefined && timeout.didTimeout() ? { timeout: timeoutMs } : {}),
  })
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
  timeout: AttemptTimeout,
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
