import { mergeClientDefaults, snapshotClientDefaults } from './internal/client-defaults.js'
import { executeRequest } from './internal/execute-request.js'
import type { ClientDefaults, HttpClient, RequestMethod, RequestOptions, ResponseType } from './types.js'

/**
 * Creates a reusable HTTP client with shared defaults such as `baseURL`,
 * headers, timeout, retry behavior, hooks, and JSON parsing behavior.
 */
export function createClient<DefaultResponseType extends ResponseType>(
  defaults: Omit<ClientDefaults, 'responseType'> & {
    responseType: DefaultResponseType
  },
): HttpClient<DefaultResponseType>

export function createClient(
  defaults?: Omit<ClientDefaults, 'responseType'> & {
    responseType?: never
  },
): HttpClient<'json'>

export function createClient(
  defaults: ClientDefaults,
): HttpClient<ResponseType>

export function createClient(
  defaults: ClientDefaults = {},
): HttpClient<ResponseType> {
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
