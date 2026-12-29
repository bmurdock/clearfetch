import type { NormalizedRequestOptions } from './normalized-request-options.js'
import type { HookRequestOptions } from '../types.js'

export function createHookRequestOptions(
  options: NormalizedRequestOptions,
  metadata: HookLifecycleMetadata,
): HookRequestOptions {
  // Hooks get a read-only metadata view rather than the internal mutable
  // execution object. This keeps hook inspection useful without turning
  // `context.options` into a hidden mutation surface.
  const snapshot: HookRequestOptions = {
    method: options.method,
    redirect: options.redirect,
    attempt: metadata.attempt,
    maxAttempts: metadata.maxAttempts,
    responseType: options.responseType,
    retry:
      options.retry === false
        ? false
        : Object.freeze({
            ...options.retry,
            retryOnStatuses: Object.freeze([...options.retry.retryOnStatuses]),
            retryOnMethods: Object.freeze([...options.retry.retryOnMethods]),
          }),
    parseJson: options.parseJson,
  }

  if (options.queryString !== undefined) {
    Object.defineProperty(snapshot, 'queryString', {
      configurable: false,
      enumerable: true,
      value: options.queryString,
      writable: false,
    })
  }

  if (options.query !== undefined) {
    Object.defineProperty(snapshot, 'query', {
      configurable: false,
      enumerable: true,
      value: options.query,
      writable: false,
    })
  }

  if (options.timeout !== undefined) {
    Object.defineProperty(snapshot, 'timeout', {
      configurable: false,
      enumerable: true,
      value: options.timeout,
      writable: false,
    })
  }

  if (options.signal !== undefined) {
    Object.defineProperty(snapshot, 'signal', {
      configurable: false,
      enumerable: true,
      value: options.signal,
      writable: false,
    })
  }

  return Object.freeze(snapshot)
}

export interface HookLifecycleMetadata {
  attempt: number
  maxAttempts: number
}
