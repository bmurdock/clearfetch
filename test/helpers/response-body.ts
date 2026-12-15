import assert from 'node:assert/strict'

export function trackResponseBodyCancellation(
  response: Response,
  onCancel: (branch: 'original' | 'clone') => void,
): Response {
  const clone = response.clone.bind(response)
  response.clone = () => {
    const clonedResponse = clone()
    const body = response.body
    const clonedBody = clonedResponse.body
    assert.ok(body)
    assert.ok(clonedBody)
    const cancelOriginal = body.cancel.bind(body)
    const cancelClone = clonedBody.cancel.bind(clonedBody)
    body.cancel = (reason) => {
      onCancel('original')
      return cancelOriginal(reason)
    }
    clonedBody.cancel = (reason) => {
      onCancel('clone')
      return cancelClone(reason)
    }
    return clonedResponse
  }
  return response
}
