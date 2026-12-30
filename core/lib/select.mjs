// AMS 共享核心：Dreaming 选材（从 Raw materials/会话原文 读身份卡与状态）。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { lintNotes } from './wiki.mjs'
import { readRoleSessions } from './state.mjs'

export function parseIdentityCard(text) {
  const card = {}
  const match = /##\s*身份卡\s*\r?\n([\s\S]*?)(?:\r?\n##\s*记录|$)/.exec(text)
  if (!match) return card
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^-\s*([^：:\r\n]+)[：:]\s*(.*)$/.exec(line.trim())
    if (m) card[m[1].trim()] = m[2].trim()
  }
  return card
}

export function rawSessionsDir(memoriaDir) {
  return join(memoriaDir, 'Raw materials', '会话原文')
}

export function scanRawSessions(memoriaDir) {
  const dir = rawSessionsDir(memoriaDir)
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.md') || name.startsWith('.')) continue
    const file = join(dir, name)
    let text
    let stat
    try {
      stat = statSync(file)
      if (!stat.isFile()) continue
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const card = parseIdentityCard(text)
    const recordAt = text.indexOf('## 记录')
    const body = recordAt >= 0 ? text.slice(recordAt) : ''
    const hasRecords = /<!--\s*ams:seq=\d+/.test(body)
    out.push({
      file,
      name,
      sessionId: card['会话号'] || basename(name, '.md'),
      parentId: card['父会话号'] || '',
      startTime: card['开始时间'] || '',
      origin: card['来源入口'] || '',
      model: card['实际模型'] || '',
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
      hasRecords,
    })
  }
  return out
}

// 笔记来源：每篇笔记用一行 `来源会话：<会话号>`（可多个用顿号/逗号分隔）标注来源；据此判断哪些会话写过笔记（自动选材的唯一来源依据）。
export function noteSourceSessions(memoriaDir) {
  const set = new Set()
  try {
    const lint = lintNotes(memoriaDir)
    for (const ids of Object.values(lint.noteSources ?? {})) {
      for (const id of ids) set.add(String(id))
    }
  } catch {
    // 确定性检查缺 Python 等情况不应让选材崩掉；没有可辨认来源就按没有笔记标注的会话处理（不进自动选材）
  }
  return set
}

// 默认选材：只选「被普通笔记 来源会话： 标注的会话」（主会话与子会话同规则）且有记录；
// 没有笔记标注的会话只留原文备查，不进自动整理；Dreaming 自己的角色子代理会话永远跳过（防自循环）；
// 已整理过且原文没变的跳过，仍在跑的跳过。失败的排在新会话前面（次夜同批重试）。
// onlySessions 为用户点名：按会话号或文件名匹配，不受状态/父子关系/笔记来源限制（手动点名可点任意会话）。
export function selectPending({ memoriaDir, state, liveRunningIds = new Set(), onlySessions = null }) {
  const raws = scanRawSessions(memoriaDir)
  if (Array.isArray(onlySessions) && onlySessions.length > 0) {
    const byId = new Map(raws.map((r) => [r.sessionId, r]))
    const byName = new Map(raws.map((r) => [r.name, r]))
    const selected = []
    const missing = []
    const skippedRunning = []
    const seen = new Set()
    for (const rawWanted of onlySessions) {
      const wanted = String(rawWanted ?? '').trim()
      if (!wanted) continue
      const name = wanted.endsWith('.md') ? wanted : `${wanted}.md`
      const rec = byId.get(wanted) ?? byName.get(name) ?? raws.find((r) => r.name.replace(/\.md$/, '') === wanted)
      if (!rec) {
        missing.push(wanted)
        continue
      }
      if (seen.has(rec.file)) continue
      seen.add(rec.file)
      if (liveRunningIds?.has(rec.sessionId)) {
        skippedRunning.push(rec)
        continue
      }
      selected.push(rec)
    }
    return { selected, skippedRunning: skippedRunning.map((r) => r.name), missing }
  }
  const noteSessions = noteSourceSessions(memoriaDir)
  const roleSessions = new Set(readRoleSessions(memoriaDir).map((entry) => entry.sessionId))
  const pending = []
  const skippedRunning = []
  for (const rec of raws) {
    if (!rec.hasRecords) continue
    if (roleSessions.has(rec.sessionId)) continue // Dreaming 自己的角色子代理会话不进选材
    if (!noteSessions.has(rec.sessionId)) continue // 自动选材只收被普通笔记 来源会话： 标注的会话（主会话与子会话同规则）；没有笔记的会话不进自动整理
    const entry = state.sessions[rec.sessionId]
    // 已整理过且原文没再变长 → 跳过；同一会话后来续写了新内容（字节数变了）→ 当新会话重新纳入。
    if (entry?.status === 'organized' && entry.organized_bytes === rec.bytes) continue
    if (liveRunningIds?.has(rec.sessionId)) {
      skippedRunning.push(rec)
      continue
    }
    pending.push({ rec, failed: entry?.status === 'failed' })
  }
  pending.sort((a, b) => {
    const failedOrder = Number(b.failed) - Number(a.failed)
    if (failedOrder !== 0) return failedOrder
    return String(a.rec.startTime).localeCompare(String(b.rec.startTime)) || a.rec.name.localeCompare(b.rec.name)
  })
  return { selected: pending.map((p) => p.rec), skippedRunning: skippedRunning.map((r) => r.name), missing: [] }
}
