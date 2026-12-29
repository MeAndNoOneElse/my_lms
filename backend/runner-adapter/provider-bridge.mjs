// SDK fetch hook: the sandbox has no TCP listener or routable interface. Only
// the *filtered* host relay socket is mounted; upstream credentials stay outside.
const paths = {
  responses: '/v1/responses',
  chat: '/v1/chat/completions',
  messages: '/v1/messages',
}

export function gatewayFetch({ model, route }) {
  const path = paths[route]
  const wireModel = model.slice(model.indexOf('/') + 1)
  if (!path || !wireModel) throw new Error('Invalid gateway profile')
  return async (input, options) => {
      const request = new Request(input, options)
      const url = new URL(request.url)
      if (url.origin !== 'http://127.0.0.1:19170' || request.method !== 'POST' || url.pathname !== path || url.search) {
        return new Response(null, { status: 403 })
      }
      try {
        const data = await request.json()
        if (data?.model !== wireModel) return new Response(null, { status: 403 })
        const response = await fetch(`http://localhost${path}`, {
          unix: '/run/provider.sock', method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream, application/json' },
          body: JSON.stringify(data), signal: request.signal,
        })
        // Keep only the protocol content type and never forward upstream headers.
        const media = response.headers.get('content-type')?.split(';')[0]
        if (!response.ok || !['text/event-stream', 'application/json'].includes(media)) {
          await response.body?.cancel()
          return Response.json({ error: { message: 'Authorized gateway rejected the request' } },
            { status: response.status >= 400 && response.status < 500 ? response.status : 502 })
        }
        return new Response(response.body, { headers: { 'Content-Type': media } })
      } catch {
        return Response.json({ error: { message: 'Authorized gateway unavailable' } }, { status: 502 })
      }
  }
}
