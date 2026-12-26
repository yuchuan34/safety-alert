// 安全警报：设好「预计到家时间」，到点推一张「安全到达」互动卡；
// 超过选定秒数（15/30/60/120）没确认，就用手机通知 + 打开拨号界面提醒/拨打。
import { appendFileSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { phoneDial, phoneNotify } from './phone.mjs'
import { helperArm, helperCall, helperCancel, helperStatus } from './helper.mjs'

export const name = 'local-safety-alert'

const GRACES = ['15', '30', '60', '90', '120', '150']
const TEST_MODE = process.env.DSH_SAFETY_TEST === '1'
const FIELDS = ['date', 'time', 'hour', 'minute', 'grace', 'action', 'number', 'helperToken']
const LOG_PATH = fileURLToPath(new URL('../safety.log', import.meta.url))

let logWrites = 0
function log (line) {
  try {
    // 日志只留最近几 MB，别把插件目录撑满。
    let size = 0
    try { size = statSync(LOG_PATH).size } catch {}
    if (size > 1024 * 1024) {
      writeFileSync(LOG_PATH, `--- ${new Date().toISOString()} log reset ---\n`)
      logWrites = 0
    }
    if (logWrites++ < 2000) appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${line}\n`)
  } catch {}
}

const pad2 = (n) => String(n).padStart(2, '0')
const dateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const timeStr = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
const dateLabel = (d) => `${d.getMonth() + 1}月${d.getDate()}日`

function parseAt (date, time) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''))
  const tm = /^(\d{2}):(\d{2})$/.exec(String(time || ''))
  if (!dm || !tm) return NaN
  const y = Number(dm[1]); const mo = Number(dm[2]); const d = Number(dm[3])
  const hh = Number(tm[1]); const mm = Number(tm[2])
  if (hh > 23 || mm > 59) return NaN
  const dt = new Date(y, mo - 1, d, hh, mm, 0, 0)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return NaN
  return dt.getTime()
}

function normDate (s) {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''))
  if (!m) return undefined
  const v = `${m[1]}-${m[2]}-${m[3]}`
  return Number.isFinite(parseAt(v, '00:00')) ? v : undefined
}

function normTime (s) {
  const raw = String(s || '').trim().replace(/：/g, ':')
  let m = /(\d{1,2}):(\d{2})/.exec(raw)
  if (!m) {
    // 只打 4 位数字（如 2330）也认：补成 23:30。
    const d = /^(\d{3,4})$/.exec(raw.replace(/\D/g, ''))
    if (!d) return undefined
    const digits = d[1].padStart(4, '0')
    m = [null, digits.slice(0, 2), digits.slice(2)]
  }
  const h = Number(m[1]); const mm = Number(m[2])
  if (h > 23 || mm > 59) return undefined
  return `${pad2(h)}:${pad2(mm)}`
}

function partsOfTime (t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''))
  if (!m) return { hour: '', minute: '' }
  const h = Number(m[1]); const mm = Number(m[2])
  if (h > 23 || mm > 59) return { hour: '', minute: '' }
  return { hour: pad2(h), minute: pad2(mm) }
}

/** 把“时”“分”两个字段合回 time；无效时不动 time 并返回 false。 */
function composeTime (d) {
  const hs = String(d.hour ?? '').trim()
  const ms = String(d.minute ?? '').trim()
  if (!/^\d{1,2}$/.test(hs) || !/^\d{1,2}$/.test(ms)) return false
  const h = Number(hs); const m = Number(ms)
  if (h > 23 || m > 59) return false
  d.hour = pad2(h); d.minute = pad2(m); d.time = `${d.hour}:${d.minute}`
  return true
}

function maskNumber (n) {
  const s = String(n || '')
  if (s.length < 7) return s
  return s.slice(0, 3) + '*'.repeat(Math.max(0, s.length - 7)) + s.slice(-4)
}

function humanLeft (ms) {
  if (ms < 60_000) return `${Math.max(1, Math.ceil(ms / 1000))} 秒`
  const mins = Math.ceil(ms / 60_000)
  if (mins < 60) return `${mins} 分钟`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}

function scalarOf (v) {
  if (v === null || v === undefined) return undefined
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  if (Array.isArray(v)) {
    for (const x of v) { const s = scalarOf(x); if (s !== undefined) return s }
    return undefined
  }
  if (typeof v === 'object') {
    for (const k of ['value', 'selected', 'text', 'v']) {
      if (Object.hasOwn(v, k)) { const s = scalarOf(v[k]); if (s !== undefined) return s }
    }
    const vals = Object.values(v)
    if (vals.length === 1) return scalarOf(vals[0])
  }
  return undefined
}

// 把 App 回调里可能的各种形状（{date}, {data:{date}}, {value:{...}}, 表单数据）都摊平成字段。
function readFields (raw) {
  const out = {}
  const seen = new Set()
  const visit = (obj, depth) => {
    if (!obj || typeof obj !== 'object' || depth > 4 || seen.has(obj)) return
    seen.add(obj)
    if (Array.isArray(obj)) { for (const x of obj) visit(x, depth + 1); return }
    for (const key of Object.keys(obj)) {
      const norm = key.startsWith('data.') ? key.slice(5) : key
      if (FIELDS.includes(norm)) {
        const s = scalarOf(obj[key])
        if (s !== undefined) out[norm] = s
      }
    }
    for (const key of ['data', 'value', 'values', 'form', 'fields']) {
      if (obj[key] && typeof obj[key] === 'object') visit(obj[key], depth + 1)
    }
  }
  visit(raw, 0)
  return out
}

export function apply (ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    const dshGo = ctx.dshGo

    let config = { number: '', grace: '60', action: 'contact', helperToken: '' }
    let draft = null
    let plan = null
    let loaded = false
    let timer = null
    const listeners = new Set()

    const todayMin = () => dateStr(new Date())
    const plusDays = (n) => dateStr(new Date(Date.now() + n * 86_400_000))

    function freshDraft (now = Date.now()) {
      const base = new Date(now + 30 * 60_000)
      base.setSeconds(0, 0)
      base.setMinutes(base.getMinutes() + ((5 - (base.getMinutes() % 5)) % 5))
      const grace = GRACES.includes(String(draft?.grace))
        ? String(draft.grace)
        : (GRACES.includes(String(config.grace)) ? String(config.grace) : '60')
      const action = (draft?.action === 'police' || config.action === 'police') ? 'police' : 'contact'
      const number = String(draft?.number ?? config.number ?? '')
      const helperToken = String(draft?.helperToken ?? config.helperToken ?? '')
      const t = timeStr(base)
      const tp = partsOfTime(t)
      return { date: dateStr(base), time: t, hour: tp.hour, minute: tp.minute, grace, action, number, helperToken }
    }

    function cleanDraft (d) {
      const out = {}
      const f = freshDraft()
      if (typeof d?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) out.date = d.date
      if (typeof d?.time === 'string' && /^\d{2}:\d{2}$/.test(d.time)) out.time = d.time
      if (GRACES.includes(String(d?.grace))) out.grace = String(d.grace)
      if (d?.action === 'contact' || d?.action === 'police') out.action = d.action
      if (typeof d?.number === 'string') out.number = d.number.slice(0, 20)
      if (typeof d?.helperToken === 'string') out.helperToken = d.helperToken.slice(0, 64)
      const merged = { ...f, ...out }
      const tp = partsOfTime(merged.time)
      merged.hour = tp.hour
      merged.minute = tp.minute
      return merged
    }

    function snapshot (now = Date.now()) {
      const form = draft ?? freshDraft(now)
      if (!plan) {
        return {
          state: 'idle',
          ...form,
          dateLabel: '',
          atText: '',
          graceText: '',
          actionText: '',
          contactText: '',
          headline: '',
          remainText: '',
          dialNote: '',
          helperText: '',
          dockLine: '',
          idleText: '未设置守护',
        }
      }
      const atParts = { label: dateLabel(new Date(plan.atMs)), time: timeStr(new Date(plan.atMs)) }
      const deadline = plan.atMs + plan.graceSec * 1000
      let headline = ''
      let remainText = ''
      if (plan.phase === 'armed') {
        remainText = `还有 ${humanLeft(Math.max(0, plan.atMs - now))}`
        headline = `守护中：预计 ${atParts.label} ${atParts.time} 到家`
      } else if (plan.phase === 'due') {
        remainText = `还剩 ${Math.max(1, Math.ceil((deadline - now) / 1000))} 秒`
        headline = '到时间了，点一下「安全到达」'
      } else {
        headline = `超过 ${plan.graceSec} 秒没有确认`
      }
      const actionText = plan.action === 'police' ? '报警（110）' : '拨打紧急联系人'
      const contactText = plan.action === 'police' ? '110' : (plan.contact ? maskNumber(plan.contact) : '未填写')
      let helperText
      if (!String(config.helperToken || '').trim()) helperText = '未启用（只打开拨号盘）'
      else if (!plan.helperChecked) helperText = '正在连接伴侣…'
      else if (plan.helperArmed) helperText = plan.action === 'police' ? '已接管（到点开拨号盘）' : '已接管（到点自动拨）'
      else helperText = '未接管（只打开拨号盘）'
      return {
        state: plan.phase,
        date: plan.date,
        time: plan.time,
        grace: String(plan.graceSec),
        action: plan.action,
        number: plan.action === 'contact' ? plan.contact : (draft?.number ?? config.number ?? ''),
        dateLabel: atParts.label,
        atText: `${atParts.label} ${atParts.time}`,
        graceText: `${plan.graceSec} 秒`,
        actionText,
        contactText,
        headline,
        remainText,
        dialNote: plan.dialNote || '',
        helperToken: String(config.helperToken || ''),
        helperText,
        dockLine: plan.phase === 'armed' ? `${atParts.label} ${atParts.time} 到家 · ${remainText}` : headline,
        idleText: '未设置守护',
      }
    }

    function savePlan () {
      return Promise.resolve(dshGo.storage.set('plan', plan))
        .catch((e) => log('save plan failed: ' + (e?.message || e)))
    }
    function saveConfig () {
      return Promise.resolve(dshGo.storage.set('config', config))
        .catch((e) => log('save config failed: ' + (e?.message || e)))
    }

    function publish (refreshViews = false) {
      const data = snapshot()
      for (const emit of [...listeners]) {
        try { emit(data) } catch (e) { log('emit failed: ' + (e?.message || e)) }
      }
      if (refreshViews) {
        try { dshGo.refresh('safety') } catch {}
        try { dshGo.refresh('safety-dock') } catch {}
      }
    }

    function subscribe (scope, emit) {
      listeners.add(emit)
      try { emit(snapshot()) } catch (e) { log('first emit failed: ' + (e?.message || e)) }
      return () => { listeners.delete(emit) }
    }

    async function notifyDue (p) {
      const label = p.action === 'police' ? '报警（110）' : '联系紧急联系人'
      log(`due ${p.id}`)
      try {
        if (!TEST_MODE) await phoneNotify('安全警报：到预计到家时间了', `点开确认「安全到达」。超过 ${p.graceSec} 秒没确认会${label}。`)
      } catch (e) {
        log('due notify failed: ' + (e?.message || e))
      }
    }

    async function escalate (p) {
      const isPolice = p.action === 'police'
      const label = isPolice ? '报警（110）' : '紧急联系人'
      const number = isPolice ? '110' : p.contact
      log(`escalate ${p.id} action=${p.action} number=${number}`)
      try {
        if (!TEST_MODE) await phoneNotify('安全警报：超时没有确认', `正在打开拨号界面：${label} ${number}`)
      } catch (e) {
        log('escalate notify failed: ' + (e?.message || e))
      }
      try {
        if (!TEST_MODE) await phoneDial(number)
        if (plan && plan.id === p.id) {
          p.dialNote = `已打开拨号界面：${label} ${number}`
          publish(true)
          savePlan()
        }
      } catch (e) {
        if (plan && plan.id === p.id) {
          p.dialNote = `拨号界面没打开，请手动拨打 ${number}`
          publish(true)
          savePlan()
        }
        log('dial failed: ' + (e?.message || e))
      }
    }

    function sleep (ms) {
      return new Promise((resolve) => {
        const t = setTimeout(resolve, ms)
        if (typeof t.unref === 'function') t.unref()
      })
    }

    async function helperCancelSafe () {
      const token = String(config.helperToken || '').trim()
      if (!token) return
      try { await helperCancel(token) } catch (e) { log('helper cancel failed: ' + (e?.message || e)) }
    }

    async function armHelper (p) {
      const token = String(config.helperToken || '').trim()
      if (!token) { p.helperChecked = true; return }
      if (!plan || plan.id !== p.id || p.phase === 'missed') { p.helperChecked = true; return }
      const number = p.action === 'police' ? '110' : p.contact
      const mode = p.action === 'police' ? 'dial' : 'call'
      const deadline = p.atMs + p.graceSec * 1000
      try {
        const r = await helperArm(token, number, deadline, mode)
        if (!plan || plan.id !== p.id) { if (r && r.ok) helperCancelSafe(); return }
        if (r && r.ok && r.exact !== false) {
          p.helperArmed = true
          p.helperExact = true
        } else {
          p.helperArmed = false
          if (r && r.ok) helperCancelSafe()
          log('helper arm rejected: ' + (r?.error || 'inexact'))
        }
      } catch (e) {
        p.helperArmed = false
        log('helper arm failed: ' + (e?.message || e))
      }
      p.helperChecked = true
      if (plan && plan.id === p.id) { savePlan(); publish(false) }
    }

    async function rearmHelper (p) {
      await helperCancelSafe()
      await armHelper(p)
    }

    async function escalateViaHelper (p) {
      await sleep(5000)
      if (!plan || plan.id !== p.id) return
      const token = String(config.helperToken || '').trim()
      let fired = false
      if (token) {
        try {
          const s = await helperStatus(token)
          if (s && s.ok && s.plan === null) fired = true
        } catch (e) {
          log('helper status failed: ' + (e?.message || e))
        }
      }
      if (fired) {
        if (!plan || plan.id !== p.id) return
        p.dialNote = p.action === 'police' ? '伴侣已打开 110 拨号盘' : `伴侣已自动拨打 ${maskNumber(p.contact)}`
        log('helper fired ' + p.id)
        savePlan()
        publish(false)
        return
      }
      // 伴侣没按计划触发（比如闹钟没响）：先让它立刻发起一次，再退到插件自己的拨号盘
      if (token) {
        try {
          const r = await helperCall(token, p.action === 'police' ? '110' : p.contact,
            p.action === 'police' ? 'dial' : 'call')
          if (r && r.ok) {
            if (!plan || plan.id !== p.id) return
            p.dialNote = p.action === 'police' ? '伴侣已打开 110 拨号盘' : `伴侣已自动拨打 ${maskNumber(p.contact)}`
            helperCancelSafe()
            log('helper immediate call ' + p.id)
            savePlan()
            publish(false)
            return
          }
        } catch (e) {
          log('helper immediate call failed: ' + (e?.message || e))
        }
      }
      log('helper did not fire; fallback ' + p.id)
      await escalate(p)
    }

    function advance (now = Date.now()) {
      if (!plan) return false
      let changed = false
      if (plan.phase === 'armed' && now >= plan.atMs) {
        plan.phase = 'due'
        changed = true
        if (!plan.dueNotified) {
          plan.dueNotified = true
          notifyDue(plan)
        }
      }
      if (plan.phase === 'due' && now >= plan.atMs + plan.graceSec * 1000) {
        const overdue = now - (plan.atMs + plan.graceSec * 1000)
        plan.phase = 'missed'
        changed = true
        if (overdue > 30 * 60_000) {
          plan.escalated = true
          plan.dialNote = '过期太久，没有自动拨号'
          log('missed expired ' + plan.id)
        } else if (!plan.escalated) {
          plan.escalated = true
          if (plan.helperArmed) {
            plan.dialNote = plan.action === 'police' ? '伴侣正在打开 110 拨号盘…' : '伴侣正在自动拨打…'
            log('missed via helper ' + plan.id)
            escalateViaHelper(plan)
          } else {
            plan.dialNote = '正在打开拨号界面…'
            escalate(plan)
          }
        }
      }
      return changed
    }

    function armTimer () {
      if (timer !== null) { clearTimeout(timer); timer = null }
      if (!plan || !loaded) return
      const now = Date.now()
      let wake
      if (plan.phase === 'armed') {
        // 最后一分钟显示的是“还有 N 秒”，必须每秒刷新，否则看着像卡死。
        const left = plan.atMs - now
        wake = Math.min(plan.atMs, now + (left <= 60_000 ? 1000 : 30_000))
      } else if (plan.phase === 'due') {
        wake = Math.min(plan.atMs + plan.graceSec * 1000, now + 1000)
      } else {
        return
      }
      timer = setTimeout(() => {
        timer = null
        const changed = advance(Date.now())
        if (changed) savePlan()
        publish(changed)
        armTimer()
      }, Math.max(25, wake - now))
      if (typeof timer.unref === 'function') timer.unref()
    }

    function setField (field, ev) {
      draft = draft ?? freshDraft()
      const obj = readFields(ev?.value)
      for (const k of FIELDS) if (obj[k] !== undefined) draft[k] = obj[k]
      const v = scalarOf(ev?.value)
      if (v !== undefined) {
        if (field === 'date') {
          const d = normDate(v)
          if (d !== undefined) draft.date = d
        } else if (field === 'time') {
          const t = normTime(v)
          if (t !== undefined) {
            draft.time = t
            const tp = partsOfTime(t)
            draft.hour = tp.hour; draft.minute = tp.minute
          }
        } else if (field === 'hour') {
          if (/^\d{1,2}$/.test(String(v)) && Number(v) <= 23) draft.hour = String(v)
        } else if (field === 'minute') {
          if (/^\d{1,2}$/.test(String(v)) && Number(v) <= 59) draft.minute = String(v)
        } else if (field === 'grace') {
          if (GRACES.includes(String(v))) draft.grace = String(v)
        } else if (field === 'action') {
          if (v === 'contact' || v === 'police') draft.action = v
        } else if (field === 'number') {
          draft.number = v.slice(0, 20)
        } else if (field === 'helperToken') {
          draft.helperToken = v.slice(0, 64)
        }
      }
      if (field === 'hour' || field === 'minute' || field === 'time') composeTime(draft)
      return undefined
    }

    function startGuard (ev) {
      draft = draft ?? freshDraft()
      const obj = readFields(ev?.value)
      for (const k of FIELDS) if (obj[k] !== undefined) draft[k] = obj[k]
      const f = { ...draft }
      f.date = normDate(obj.date) ?? f.date
      // 兼容只传 time 的调用；新表单传 hour/minute 时以时、分为准。
      if (obj.hour === undefined && obj.minute === undefined && obj.time !== undefined) {
        const t = normTime(obj.time)
        if (t !== undefined) {
          f.time = t
          const tp = partsOfTime(t)
          f.hour = tp.hour; f.minute = tp.minute
        }
      }
      if (!composeTime(f)) return { toast: '时或分钟不对' }
      const atMs = parseAt(f.date, f.time)
      if (!Number.isFinite(atMs)) return { toast: '日期或时间不对' }
      if (atMs <= Date.now() + 1000) return { toast: '这个时间已经过了' }
      if (!GRACES.includes(String(f.grace))) return { toast: '先选超过多久算超时' }
      if (f.action !== 'contact' && f.action !== 'police') return { toast: '先选超时后怎么做' }
      const number = String(f.number || '').replace(/[^\d+]/g, '')
      if (f.action === 'contact' && !/^\+?\d{5,20}$/.test(number)) return { toast: '先填紧急联系人号码' }
      const helperToken = String(f.helperToken || '').trim().slice(0, 64)
      config = {
        ...config,
        number: number || config.number,
        grace: String(f.grace),
        action: f.action,
        helperToken,
      }
      plan = {
        id: 'p' + Date.now().toString(36),
        date: f.date,
        time: f.time,
        atMs,
        graceSec: Number(f.grace),
        action: f.action,
        contact: f.action === 'contact' ? number : '',
        phase: 'armed',
        dueNotified: false,
        escalated: false,
        dialNote: '',
        helperArmed: false,
        helperExact: false,
        helperChecked: false,
      }
      draft = { ...f, number: f.action === 'contact' ? number : (f.number || number), helperToken }
      log(`start ${plan.id} at=${plan.date} ${plan.time} grace=${plan.graceSec} action=${plan.action}`)
      savePlan()
      saveConfig()
      publish(true)
      armTimer()
      armHelper(plan)
      return { toast: '守护已开始' }
    }

    function arrive () {
      if (!plan) return { toast: '现在没有进行中的守护' }
      log(`arrived ${plan.id}`)
      const prev = plan
      const tp = partsOfTime(prev.time)
      draft = {
        ...freshDraft(),
        date: prev.date,
        time: prev.time,
        hour: tp.hour,
        minute: tp.minute,
        grace: String(prev.graceSec),
        action: prev.action,
        number: prev.action === 'contact' ? prev.contact : (draft?.number ?? config.number ?? ''),
      }
      plan = null
      helperCancelSafe()
      savePlan()
      publish(true)
      armTimer()
      return { toast: '已确认安全到达' }
    }

    function cancelPlan () {
      if (!plan) return { toast: '现在没有进行中的守护' }
      log(`cancel ${plan.id}`)
      plan = null
      helperCancelSafe()
      savePlan()
      publish(true)
      armTimer()
      return { toast: '已取消守护' }
    }

    function snooze () {
      if (!plan) return { toast: '现在没有进行中的守护' }
      const p = plan
      p.atMs = Date.now() + 5 * 60_000
      const d = new Date(p.atMs)
      p.date = dateStr(d)
      p.time = timeStr(d)
      p.phase = 'armed'
      p.dueNotified = false
      p.escalated = false
      p.dialNote = ''
      p.helperArmed = false
      p.helperExact = false
      p.helperChecked = false
      const tp = partsOfTime(p.time)
      draft = { ...(draft ?? freshDraft()), date: p.date, time: p.time, hour: tp.hour, minute: tp.minute }
      log(`snooze ${p.id} -> ${p.date} ${p.time}`)
      savePlan()
      publish(true)
      armTimer()
      rearmHelper(p)
      return { toast: '已推迟 5 分钟' }
    }

    function retryDial () {
      if (!plan) return { toast: '现在没有警报' }
      const isPolice = plan.action === 'police'
      const label = isPolice ? '报警（110）' : '紧急联系人'
      const number = isPolice ? '110' : plan.contact
      return {
        pending: { label: '正在打开拨号界面', timeoutMs: 15_000 },
        result: async () => {
          const token = String(config.helperToken || '').trim()
          if (token) {
            try {
              const r = await helperCall(token, number, isPolice ? 'dial' : 'call')
              if (r && r.ok) {
                return { toast: r.mode === 'call' ? `伴侣已自动拨打：${label}` : `已打开拨号界面：${label}` }
              }
            } catch (e) {
              log('helper retry failed: ' + (e?.message || e))
            }
          }
          try {
            if (!TEST_MODE) await phoneDial(number)
            return { toast: `已打开拨号界面：${label}` }
          } catch (e) {
            log('retry dial failed: ' + (e?.message || e))
            return { toast: `没打开拨号界面，请手动拨打 ${number}` }
          }
        },
      }
    }

    function testHelper () {
      return {
        pending: { label: '正在连接伴侣', timeoutMs: 10_000 },
        result: async () => {
          const token = String(draft?.helperToken ?? config.helperToken ?? '').trim()
          if (!token) return { toast: '先填伴侣令牌' }
          try {
            const s = await helperStatus(token)
            if (!s.ok) return { toast: '令牌不对' }
            if (!s.callPermission) return { toast: '伴侣在线，但还没给拨号权限' }
            return { toast: '伴侣在线，拨号权限已给' }
          } catch (e) {
            return { toast: '连不上伴侣，确认服务已启动' }
          }
        },
      }
    }

    function buildPanelView () {
      const s = plan?.phase ?? 'idle'
      if (s === 'idle') {
        return {
          v: 2,
          type: 'stack',
          accent: 'blue',
          children: [
            { type: 'callout', tone: 'info', text: '设好回家的时间。到点会弹出「安全到达」，没确认就按你选的方式提醒你。' },
            {
              type: 'form',
              submit: 'start',
              submitLabel: '开始守护',
              children: [
                { type: 'date', label: '几月几日', bind: 'data.date', onChange: 'set-date', minDate: todayMin(), maxDate: plusDays(31) },
                {
                  type: 'row',
                  children: [
                    { type: 'number', label: '时', bind: 'data.hour', min: 0, max: 23, step: 1, onChange: 'set-hour' },
                    { type: 'number', label: '分', bind: 'data.minute', min: 0, max: 59, step: 1, onChange: 'set-minute' },
                  ],
                },
                {
                  type: 'segmented',
                  label: '超过这个时间（秒）',
                  bind: 'data.grace',
                  options: [
                    { label: '15 秒', value: '15' },
                    { label: '30 秒', value: '30' },
                    { label: '60 秒', value: '60' },
                    { label: '90 秒', value: '90' },
                    { label: '120 秒', value: '120' },
                    { label: '150 秒', value: '150' },
                  ],
                  onChange: 'set-grace',
                },
                {
                  type: 'select',
                  label: '超时还没确认',
                  bind: 'data.action',
                  options: [
                    { label: '拨打紧急联系人', value: 'contact' },
                    { label: '报警（110）', value: 'police' },
                  ],
                  onChange: 'set-action',
                },
                { type: 'textField', label: '紧急联系人号码', bind: 'data.number', placeholder: '填写手机号', maxLength: 20, onChange: 'set-number' },
                { type: 'textField', label: '伴侣令牌（可不填）', bind: 'data.helperToken', placeholder: '填了才能超时自动直拨', maxLength: 64, onChange: 'set-helper' },
              ],
            },
            { type: 'text', text: '不填伴侣令牌：超时只能打开拨号盘。填了并连上「安全直拨」伴侣：普通号码到点自动拨出；110/120 仍只开拨号盘。', tone: 'muted' },
            { type: 'actions', items: [{ label: '测试伴侣连接', action: 'test-helper' }] },
          ],
        }
      }
      const tone = s === 'armed' ? 'good' : s === 'due' ? 'warn' : 'bad'
      const accent = s === 'armed' ? 'green' : s === 'due' ? 'amber' : 'red'
      const children = [
        { type: 'callout', tone, text: { $: 'data.headline' } },
      ]
      if (s !== 'missed') {
        children.push({ type: 'text', text: { $: 'data.remainText' }, style: { size: 'title', weight: 'bold' } })
      }
      children.push({
        type: 'keyValue',
        items: [
          { label: '预计到家', value: { $: 'data.atText' } },
          { label: '超过后', value: { $: 'data.graceText' } },
          { label: '超时动作', value: { $: 'data.actionText' } },
          { label: '紧急联系人', value: { $: 'data.contactText' } },
          { label: '伴侣直拨', value: { $: 'data.helperText' } },
        ],
      })
      if (s === 'missed') {
        children.push({ type: 'text', text: { $: 'data.dialNote' }, tone: 'muted' })
      }
      const acts = [{ label: '安全到达', action: 'arrived', style: 'primary', icon: 'check' }]
      if (s === 'due') acts.push({ label: '晚 5 分钟', action: 'snooze' })
      if (s === 'missed') acts.push({ label: '重新拨号', action: 'retry-dial' })
      acts.push({ label: s === 'missed' ? '停止警报' : '取消守护', action: 'cancel' })
      children.push({ type: 'actions', items: acts })
      return { v: 2, type: 'stack', accent, children }
    }

    function buildDockView () {
      const s = plan?.phase
      if (!s) {
        return {
          v: 2,
          type: 'stack',
          children: [
            { type: 'text', text: { $: 'data.idleText' } },
            { type: 'actions', items: [{ label: '设置', action: 'open-panel' }] },
          ],
        }
      }
      if (s === 'armed') {
        return {
          v: 2,
          type: 'stack',
          children: [
            { type: 'text', text: { $: 'data.dockLine' } },
            {
              type: 'actions',
              items: [
                { label: '查看', action: 'open-panel' },
                { label: '安全到达', action: 'arrived' },
              ],
            },
          ],
        }
      }
      if (s === 'due') {
        return {
          v: 2,
          type: 'stack',
          accent: 'amber',
          children: [
            { type: 'callout', tone: 'warn', text: { $: 'data.headline' } },
            { type: 'text', text: { $: 'data.remainText' }, style: { size: 'title', weight: 'bold' } },
            {
              type: 'actions',
              items: [
                { label: '安全到达', action: 'arrived', icon: 'check' },
                { label: '晚 5 分钟', action: 'snooze' },
                { label: '查看', action: 'open-panel' },
              ],
            },
          ],
        }
      }
      return {
        v: 2,
        type: 'stack',
        accent: 'red',
        children: [
          { type: 'callout', tone: 'bad', text: { $: 'data.headline' } },
          { type: 'text', text: { $: 'data.dialNote' }, tone: 'muted' },
          {
            type: 'actions',
            items: [
              { label: '安全到达', action: 'arrived', icon: 'check' },
              { label: '重新拨号', action: 'retry-dial' },
              { label: '查看', action: 'open-panel' },
            ],
          },
        ],
      }
    }

    // ── 注册界面与处理 ───────────────────────────────────────────────
    dshGo.on('open-setup', () => {
      if (!plan) draft = freshDraft()
      return { open: 'panel:safety' }
    })

    const commonActions = {
      'open-panel': () => ({ open: 'panel:safety' }),
      arrived: () => arrive(),
      snooze: () => snooze(),
      cancel: () => cancelPlan(),
      'retry-dial': () => retryDial(),
    }

    dshGo.panel('safety', {
      view: () => buildPanelView(),
      data: subscribe,
      actions: {
        ...commonActions,
        'set-date': (scope, ev) => setField('date', ev),
        'set-time': (scope, ev) => setField('time', ev),
        'set-hour': (scope, ev) => setField('hour', ev),
        'set-minute': (scope, ev) => setField('minute', ev),
        'set-grace': (scope, ev) => setField('grace', ev),
        'set-action': (scope, ev) => setField('action', ev),
        'set-number': (scope, ev) => setField('number', ev),
        'set-helper': (scope, ev) => setField('helperToken', ev),
        'test-helper': () => testHelper(),
        start: (scope, ev) => startGuard(ev),
      },
    })

    dshGo.dock('safety-dock', {
      view: () => buildDockView(),
      data: subscribe,
      actions: {
        'open-panel': () => ({ open: 'panel:safety' }),
        arrived: () => arrive(),
        snooze: () => snooze(),
        cancel: () => cancelPlan(),
        'retry-dial': () => retryDial(),
      },
    })

    try {
      dshGo.onEvent('app.foreground', () => {
        if (!loaded) return
        const changed = advance(Date.now())
        if (changed) savePlan()
        publish(changed)
        armTimer()
      })
    } catch (e) {
      log('onEvent(app.foreground) failed: ' + (e?.message || e))
    }

    if (typeof ctx.on === 'function') {
      ctx.on('dispose', () => {
        if (timer !== null) { clearTimeout(timer); timer = null }
        listeners.clear()
      })
    }

    // ── 启动时恢复 ──────────────────────────────────────────────────
    ;(async () => {
      try {
        const [c, p, d] = await Promise.all([
          Promise.resolve(dshGo.storage.get('config')).catch(() => undefined),
          Promise.resolve(dshGo.storage.get('plan')).catch(() => undefined),
          Promise.resolve(dshGo.storage.get('draft')).catch(() => undefined),
        ])
        if (c && typeof c === 'object') {
          if (typeof c.number === 'string') config.number = c.number.slice(0, 20)
          if (GRACES.includes(String(c.grace))) config.grace = String(c.grace)
          if (c.action === 'contact' || c.action === 'police') config.action = c.action
          if (typeof c.helperToken === 'string') config.helperToken = c.helperToken.slice(0, 64)
        }
        if (p && typeof p === 'object' && typeof p.phase === 'string'
          && Number.isFinite(p.atMs) && Number.isFinite(p.graceSec)) {
          plan = {
            id: String(p.id || 'p' + Date.now().toString(36)),
            date: String(p.date || dateStr(new Date(p.atMs))),
            time: String(p.time || timeStr(new Date(p.atMs))),
            atMs: p.atMs,
            graceSec: p.graceSec,
            action: p.action === 'police' ? 'police' : 'contact',
            contact: String(p.contact || ''),
            phase: ['armed', 'due', 'missed'].includes(p.phase) ? p.phase : 'armed',
            dueNotified: p.dueNotified === true,
            escalated: p.escalated === true,
            dialNote: String(p.dialNote || ''),
            helperArmed: p.helperArmed === true,
            helperExact: p.helperExact === true,
            helperChecked: p.helperChecked === true,
          }
        }
        draft = (d && typeof d === 'object') ? cleanDraft(d) : freshDraft()
        loaded = true
        if (plan) {
          const changed = advance(Date.now())
          if (changed) savePlan()
          publish(true)
          armTimer()
          if (plan && plan.phase !== 'missed' && String(config.helperToken || '').trim()) armHelper(plan)
        } else {
          publish(true)
        }
        log('loaded plan=' + (plan ? `${plan.id}:${plan.phase}` : 'none'))
      } catch (e) {
        loaded = true
        draft = draft ?? freshDraft()
        log('load failed: ' + (e?.message || e))
      }
    })()
  })
}
