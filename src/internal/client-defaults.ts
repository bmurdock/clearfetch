import { ConfigError } from '../errors.js'
import type { ClientDefaults } from '../types.js'
import { mergeHooks } from './hooks.js'
import {
  normalizeParseJson,
  normalizeRedirect,
  normalizeResponseType,
  normalizeTimeout,
  toAbsoluteURL,
} from './normalize-request.js'
import { normalizeRetry } from './retry-policy.js'
import { canForwardSensitiveHeaders, removeSensitiveHeaders } from './sensitive-headers.js'

export function mergeClientDefaults(
  parent: ClientDefaults,
  child: ClientDefaults,
): ClientDefaults {
  const overrides = snapshotClientDefaults(child)
  const merged: ClientDefaults = {}

  mergeScalarDefaults(merged, parent, overrides)
  mergeHeaderDefaults(merged, parent, overrides)
  mergeHookDefaults(merged, parent, overrides)

  return merged
}

export function snapshotClientDefaults(defaults: ClientDefaults): ClientDefaults {
  if (
    typeof defaults !== 'object' ||
    defaults === null ||
    Array.isArray(defaults)
  ) {
    throw new ConfigError('`defaults` must be an object')
  }

  const snapshot: ClientDefaults = {}
  const { baseURL, headers, redirect, timeout, responseType, retry, hooks, parseJson } = defaults
  if (baseURL === null) {
    throw new ConfigError('`baseURL` must be a string or URL')
  }
  if (headers === null) {
    throw new ConfigError('`headers` must not be null')
  }

  snapshotBaseURL(snapshot, baseURL)
  if (headers !== undefined) snapshot.headers = createHeaders(headers)
  if (redirect !== undefined) snapshot.redirect = normalizeRedirect(redirect)
  const validTimeout = normalizeTimeout(timeout)
  if (validTimeout !== undefined) snapshot.timeout = validTimeout
  if (responseType !== undefined) snapshot.responseType = normalizeResponseType(responseType)
  if (retry !== undefined) snapshot.retry = normalizeRetry(undefined, retry)
  if (hooks !== undefined) snapshot.hooks = mergeHooks(undefined, hooks)
  if (parseJson !== undefined) snapshot.parseJson = normalizeParseJson(parseJson)
  return snapshot
}

function mergeScalarDefaults(
  merged: ClientDefaults,
  parent: ClientDefaults,
  child: ClientDefaults,
): void {
  snapshotBaseURL(merged, child.baseURL ?? parent.baseURL)

  const redirect = child.redirect ?? parent.redirect
  if (redirect !== undefined) merged.redirect = redirect

  const timeout = child.timeout ?? parent.timeout
  if (timeout !== undefined) {
    merged.timeout = timeout
  }

  const responseType = child.responseType ?? parent.responseType
  if (responseType !== undefined) {
    merged.responseType = responseType
  }

  const retry = child.retry ?? parent.retry
  if (retry !== undefined) {
    merged.retry = retry
  }

  const parseJson = child.parseJson ?? parent.parseJson
  if (parseJson !== undefined) {
    merged.parseJson = parseJson
  }
}

function mergeHeaderDefaults(
  merged: ClientDefaults,
  parent: ClientDefaults,
  child: ClientDefaults,
): void {
  const headers = createHeaders(parent.headers)
  if (
    parent.baseURL !== undefined &&
    merged.baseURL !== undefined &&
    !canForwardSensitiveHeaders(new URL(parent.baseURL).origin, new URL(merged.baseURL).origin)
  ) {
    removeSensitiveHeaders(headers)
  }
  const childHeaders = createHeaders(child.headers)
  for (const [key, value] of childHeaders.entries()) {
    headers.set(key, value)
  }
  if ([...headers.keys()].length > 0) {
    merged.headers = headers
  }
}

function mergeHookDefaults(
  merged: ClientDefaults,
  parent: ClientDefaults,
  child: ClientDefaults,
): void {
  const hooks = mergeHooks(parent.hooks, child.hooks)

  if (hooks.beforeRequest.length + hooks.afterResponse.length + hooks.onError.length > 0) {
    merged.hooks = hooks
  }
}

function snapshotBaseURL(
  snapshot: ClientDefaults,
  baseURL: ClientDefaults['baseURL'],
): void {
  if (baseURL === undefined) {
    return
  }
  const url = toAbsoluteURL(baseURL, '`baseURL` must be a string or URL')
  snapshot.baseURL = typeof baseURL === 'string' ? baseURL : url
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
