// 直连 DSH 手机桥接（abstract unix socket），用 MCP JSON-RPC 发通知 / 打开拨号界面。
// 桥接配置每次连接都重新读取：socket 名每次引擎启动都可能变化。
import net from 'node:net'
import { readFileSync } from 'node:fs'

const BRIDGE = '/var/lib/dsh-app/phone/bridge.json'

export function connectPhone () {
  return new Promise((resolve, reject) => {
    const cfg = JSON.parse(readFileSync(BRIDGE, 'utf8'))
    const sock = net.connect({ path: '\0' + cfg.abstract })
    let buf = ''
    let nextId = 1
    let connected = false
    const pending = new Map()

    const failAll = (error) => {
      for (const p of pending.values()) {
        clearTimeout(p.timer)
        p.reject(error)
      }
      pending.clear()
    }

    sock.setEncoding('utf8')
    sock.on('connect', () => {
      connected = true
      sock.write(JSON.stringify({ dshPhone: 1, token: cfg.token }) + '\n')
      resolve(api)
    })
    sock.on('error', (error) => {
      if (!connected) reject(error)
      failAll(error)
    })
    sock.on('close', () => {
      failAll(new Error('phone bridge closed'))
    })
    sock.on('data', (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        const p = pending.get(msg.id)
        if (!p) continue
        pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new Error(msg.error.message || 'phone bridge error'))
        else p.resolve(msg.result)
      }
    })

    const call = (method, params, timeoutMs = 12000) => new Promise((res, rej) => {
      if (sock.destroyed) { rej(new Error('phone bridge closed')); return }
      const id = nextId++
      const timer = setTimeout(() => {
        if (pending.delete(id)) rej(new Error(method + ' timeout'))
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      pending.set(id, { resolve: res, reject: rej, timer })
      try {
        sock.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      } catch (error) {
        clearTimeout(timer)
        pending.delete(id)
        rej(error)
      }
    })

    const api = {
      request: call,
      async init () {
        await call('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'local-safety-alert', version: '0.1.0' },
        })
        sock.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
      },
      async callTool (name, args = {}) {
        const r = await call('tools/call', { name, arguments: args })
        const text = (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')
        if (r?.isError) throw new Error(text || 'phone tool failed')
        return text
      },
      close () { try { sock.end() } catch {} },
    }
  })
}

export async function phoneNotify (title, text) {
  const phone = await connectPhone()
  try {
    await phone.init()
    await phone.callTool('notify', { title, text })
  } finally {
    phone.close()
  }
}

export async function phoneDial (number) {
  const phone = await connectPhone()
  try {
    await phone.init()
    await phone.callTool('intent', { kind: 'dial', number })
  } finally {
    phone.close()
  }
}
