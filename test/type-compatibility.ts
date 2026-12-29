// @ts-expect-error internal execution options are not public in v2
import type { NormalizedRequestOptions } from '../dist/index.js'
import {
  ConfigError,
  HttpError,
  NetworkError,
  ParseError,
  TimeoutError,
  createClient,
  isHttpClientError,
  isHttpError,
  request,
  type BeforeRequestHook,
  type ErrorContext,
  type HttpClient,
  type RequestOptions,
  type ResponseType,
} from '../dist/index.js'

const jsonClient: HttpClient = createClient()
const noRedirects = createClient({ redirect: 'error' })
void noRedirects.extend({ redirect: 'follow' }).get('https://example.test', { redirect: 'error' })
// @ts-expect-error clearfetch does not expose manual redirect handling
void request('https://example.test', { redirect: 'manual' })
const jsonResult: Promise<{ ok: boolean } | undefined> =
  jsonClient.get<{ ok: boolean }>('https://api.example.com/status')

const textClient = createClient({ responseType: 'text' })
const textResult: Promise<string> = textClient.get(
  'https://api.example.com/status',
)
// @ts-expect-error a text client cannot promise JSON results
const legacyTextClient: HttpClient = textClient

const rawClient = textClient.extend({ responseType: 'raw' })
const rawResult: Promise<Response> = rawClient.get(
  'https://api.example.com/status',
)
// @ts-expect-error an extended raw client cannot promise JSON results
const legacyRawClient: HttpClient = rawClient
const typedRawClient: HttpClient<'raw'> = rawClient
void typedRawClient

const requestResult: Promise<ArrayBuffer> = request(
  'https://api.example.com/data',
  { responseType: 'arrayBuffer' },
)

const explicitJsonResult: Promise<{ ok: boolean } | undefined> =
  textClient.get<{ ok: boolean }>('https://api.example.com/status', {
    responseType: 'json',
  })

const inheritedTextClient = textClient.extend({
  headers: { Accept: 'text/plain' },
})
const inheritedTextResult: Promise<string> = inheritedTextClient.get(
  'https://api.example.com/status',
)

const postResult: Promise<string> = jsonClient.post(
  'https://api.example.com/items',
  {
    json: { name: 'example' },
    responseType: 'text',
  },
)

const requestOptions: RequestOptions = {
  method: 'POST',
  body: 'example',
}

const beforeRequest: BeforeRequestHook = ({ headers, options }) => {
  headers.set('x-attempt', String(options.attempt))
  if (options.query !== undefined) {
    const { tags } = options.query
    if (typeof tags === 'object' && tags !== null) {
      const firstTag = tags[0]
      void firstTag
      // @ts-expect-error query arrays in hook metadata cannot be mutated
      tags.push('extra')
    }
    // @ts-expect-error query records in hook metadata cannot be mutated
    options.query.tags = ['replacement']
  }
}

const errorContext: ErrorContext = {
  input: 'https://api.example.com/status',
  error: new NetworkError('offline'),
}

function readErrorDetails(error: unknown) {
  if (isHttpClientError(error)) {
    const code: string = error.code
    // @ts-expect-error a general client error need not have an HTTP status
    error.status
    void code
  }
  if (isHttpError(error)) {
    const status: number = error.status
    const response: Response = error.response
    void status
    void response
  }
}

readErrorDetails(new ConfigError('invalid configuration'))
readErrorDetails(new ParseError({ response: new Response('invalid'), responseType: 'json' }))
readErrorDetails(new TimeoutError(100))
readErrorDetails(new HttpError({
  status: 404,
  statusText: 'Not Found',
  response: new Response('missing', { status: 404 }),
}))

request('https://api.example.com/items', {
  method: 'POST',
  json: { name: 'example' },
})

// @ts-expect-error request bodies require a body-capable method
request('https://api.example.com/items', { method: 'GET', json: { name: 'example' } })

jsonClient.get('https://api.example.com/items', {
  // @ts-expect-error GET helpers do not accept request bodies
  body: 'invalid',
})

// @ts-expect-error body and json options are mutually exclusive
jsonClient.post('https://api.example.com/items', { body: 'example', json: { name: 'example' } })

void jsonResult
void textResult
void legacyTextClient
void rawResult
void legacyRawClient
void requestResult
void explicitJsonResult
void inheritedTextResult
void postResult
void requestOptions
void beforeRequest
void errorContext

function forwardOptions(options: RequestOptions, responseType: ResponseType) {
  type Result = Promise<{ ok: boolean } | Response | string | Blob | ArrayBuffer | undefined>
  const direct: Result = request<{ ok: boolean }>('https://api.example.com', options)
  const shared: Result = jsonClient.request<{ ok: boolean }>('https://api.example.com', options)
  const dynamic = rawClient.get<{ ok: boolean }>('https://api.example.com', { responseType })
  const dynamicDirect: Result = request<{ ok: boolean }>('https://api.example.com', { responseType })
  // @ts-expect-error a dynamic response mode cannot promise JSON
  const invalid: Promise<{ ok: boolean } | undefined> = dynamic
  const dynamicClient: HttpClient<ResponseType> = rawClient
  // @ts-expect-error an unknown default mode cannot promise JSON
  const invalidClient: HttpClient = dynamicClient
  // @ts-expect-error extracted methods cannot promise JSON for a dynamic default
  const invalidGet: HttpClient['get'] = dynamicClient.get
  void invalidGet
  void direct
  void shared
  void dynamicDirect
  void invalid
  void invalidClient
}
void forwardOptions
