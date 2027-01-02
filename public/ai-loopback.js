// Dedicated worker with a loopback-only CSP. Windows can host the local
// model while the viewer runs inside WSL. No credentials or redirects.
self.onmessage = async ({ data: { url, body } }) => {
  try {
    const endpoint = new URL(url)
    if (
      endpoint.protocol !== 'http:' ||
      endpoint.hostname !== '127.0.0.1' ||
      !endpoint.port ||
      endpoint.username ||
      endpoint.password
    )
      throw Error()
    const result = await fetch(endpoint, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!result.ok) {
      self.postMessage({ status: result.status })
      return
    }
    const reader = result.body.getReader(),
      decoder = new TextDecoder()
    let length = 0,
      text = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((length += value.byteLength) > 2 * 1024 * 1024) throw Error()
      text += decoder.decode(value, { stream: true })
    }
    self.postMessage({ data: JSON.parse(text + decoder.decode()) })
  } catch {
    self.postMessage({ failed: true })
  }
}
