// AMS 共享核心：Dreaming 进度小账 Dreaming/state.json。
// 只由主理宿主写；记每场会话状态（organized/failed/running）与最近一次每晚触发的本地日期。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from './fsutil.mjs'

export const STATE_VERSION = 1

export function emptyState() {
  return { version: STATE_VERSION, last_nightly_date: null, sessions: {} }
}

export function stateFile(memoriaDir) {
  return join(memoriaDir, 'Dreaming', 'state.json')
}

export function readState(memoriaDir) {
  const file = stateFile(memoriaDir)
  if (!existsSync(file)) return { state: emptyState(), dirty: true, existed: false, file }
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`Dreaming/state.json 无法解析：${file}（${error.message}）`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.sessions || typeof raw.sessions !== 'object' || Array.isArray(raw.sessions)) {
    throw new Error(`Dreaming/state.json 结构损坏（缺少 sessions 对象）：${file}`)
  }
  let dirty = raw.version !== STATE_VERSION || typeof raw.last_nightly_date !== 'string' && raw.last_nightly_date !== null && raw.last_nightly_date !== undefined
  const state = {
    version: STATE_VERSION,
    last_nightly_date: typeof raw.last_nightly_date === 'string' ? raw.last_nightly_date : null,
    sessions: {},
  }
  if (raw.version === undefined || raw.last_nightly_date === undefined) dirty = true
  for (const [id, entry] of Object.entries(raw.sessions)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      dirty = true
      continue
    }
    const copy = { ...entry }
    if (copy.status === 'running') {
      // 启动时遗留「进行中」视作待重试。
      copy.status = 'failed'
      copy.last_error = '上次运行中断（状态为进行中），按失败待重试'
      copy.updated_at = typeof copy.updated_at === 'string' ? copy.updated_at : new Date(0).toISOString()
      dirty = true
    }
    if (!['organized', 'failed', 'running'].includes(copy.status)) {
      dirty = true
      continue
    }
    state.sessions[id] = copy
  }
  return { state, dirty, existed: true, file }
}

export function writeState(memoriaDir, state) {
  atomicWriteFile(stateFile(memoriaDir), `${JSON.stringify(state, null, 2)}\n`)
}

export function setSessionStatus(state, sessionId, status, details = {}) {
  const prev = state.sessions[sessionId] ?? {}
  const next = { ...prev, ...details, status, updated_at: details.updated_at ?? new Date().toISOString() }
  if (details.last_error === undefined && status !== 'failed') delete next.last_error
  state.sessions[sessionId] = next
  return next
}

// Dreaming 自己的角色子代理会话（analyzer/organizer）登记：选材时永远跳过，防止 Dreaming 整理自己造成的自循环。
// 与进度小账分开存，避免状态小账升级结构；只由主理宿主在角色子代理启动时追加。
export function roleSessionsFile(memoriaDir) {
  return join(memoriaDir, 'Dreaming', 'role-sessions.json')
}

export function readRoleSessions(memoriaDir) {
  const file = roleSessionsFile(memoriaDir)
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.filter((entry) => entry && typeof entry.sessionId === 'string' && entry.sessionId)
  } catch {
    return []
  }
}

export function recordRoleSession(memoriaDir, sessionId, meta = {}) {
  const id = String(sessionId ?? '').trim()
  if (!id) return false
  const list = readRoleSessions(memoriaDir)
  if (list.some((entry) => entry.sessionId === id)) return false
  list.push({
    sessionId: id,
    role: String(meta.role ?? ''),
    label: String(meta.label ?? ''),
    recorded_at: new Date().toISOString(),
  })
  atomicWriteFile(roleSessionsFile(memoriaDir), `${JSON.stringify(list, null, 2)}\n`)
  return true
}
