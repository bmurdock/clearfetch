export const SENSITIVE_HEADER_NAMES = [
  'authorization',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'x-api-key',
  'api-key',
] as const

export function canForwardSensitiveHeaders(baseOrigin: string | undefined, targetOrigin: string): boolean {
  return baseOrigin === undefined || (baseOrigin !== 'null' && baseOrigin === targetOrigin)
}

export function removeSensitiveHeaders(headers: Headers): void {
  for (const name of SENSITIVE_HEADER_NAMES) {
    headers.delete(name)
  }
}
