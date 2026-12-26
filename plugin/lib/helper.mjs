// 安全直拨（伴侣 APK）的本机 HTTP 接口客户端。
// APK 只监听 127.0.0.1:17890，所有请求都要带 X-Token。
const BASE = 'http://127.0.0.1:17890'

async function call (path, { method = 'GET', token = '', body, timeoutMs = 3500 } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'x-token': String(token || ''),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  let json
  try { json = await res.json() } catch { throw new Error('伴侣返回了看不懂的东西') }
  if (json === null || typeof json !== 'object') throw new Error('伴侣返回为空')
  return json
}

export function helperStatus (token) {
  return call('/status', { token })
}

export function helperArm (token, number, deadlineMs, mode = 'call') {
  return call('/arm', { method: 'POST', token, body: { number, deadlineMs, mode } })
}

export function helperCancel (token) {
  return call('/cancel', { method: 'POST', token, body: {} })
}

export function helperCall (token, number, mode = 'call') {
  return call('/call', { method: 'POST', token, body: { number, mode } })
}
