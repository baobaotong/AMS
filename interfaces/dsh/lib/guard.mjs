// DSH 适配器：把核心纯策略（core/lib/policy.mjs）接到 DSH 的 tools.guard / tools.restrict。
// DSH 专有 API 只在本目录出现；核心策略宿主无关。
import { isAbsolute, resolve } from 'node:path'

export const WRITE_TOOL_NAMES = ['write', 'edit', 'apply_patch']

function parseArgs(args) {
  if (args && typeof args === 'object') return args
  if (typeof args === 'string') {
    try {
      const parsed = JSON.parse(args)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

// 从子代理会话事件里读任务提示词，找知识 wiki 建库角色机械标记：
//   AMS角色：extractor；知识库：<库名>
export function readAgentText(agent, ctx) {
  let session = null
  try {
    session = ctx?.get?.('sessions')?.get?.(agent?.id) ?? agent?.session ?? null
  } catch {
    session = agent?.session ?? null
  }
  let events = []
  try {
    events = session?.snapshotEvents?.() ?? []
  } catch {
    events = []
  }
  const parts = []
  for (const event of events) {
    if (event?.type !== 'user/message') continue
    const content = event.data?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n')
}

export function detectAgentRole({ agent, ctx, core, rolePrompts, knowledgeRoles }) {
  if (!agent) return { role: 'session', library: null, restricted: false }
  const registered = rolePrompts?.policyFor?.(agent) ?? null
  if (registered?.role) return { role: registered.role, library: registered.library ?? null, restricted: Boolean(registered.restricted) }
  const key = String(agent.id ?? '')
  if (knowledgeRoles?.has?.(key)) {
    const known = knowledgeRoles.get(key)
    return { role: known.role, library: known.library, restricted: true }
  }
  const marker = core.parseKnowledgeRoleMarker?.(readAgentText(agent, ctx)) ?? null
  if (marker) {
    knowledgeRoles?.set?.(key, marker)
    return { role: marker.role, library: marker.library, restricted: true }
  }
  return { role: 'session', library: null, restricted: false }
}

export function sessionBaseDir(agent, ctx, fallback = process.cwd()) {
  try {
    const wd = ctx?.get?.('workingDirectory')?.get?.(agent?.session)
    if (wd) return wd
  } catch {
    // ignore
  }
  const headerCwd = agent?.session?.header?.cwd
  if (typeof headerCwd === 'string' && headerCwd) return headerCwd
  return fallback
}

function resolveTarget(raw, baseDir) {
  const text = String(raw ?? '').trim().replace(/^["']|["']$/g, '')
  if (!text) return null
  return isAbsolute(text) ? resolve(text) : resolve(baseDir, text)
}

export function extractWriteTargets(toolName, rawArgs, baseDir) {
  const args = parseArgs(rawArgs)
  if (toolName === 'write' || toolName === 'edit') {
    const target = resolveTarget(args.file_path, baseDir)
    return target ? [target] : []
  }
  if (toolName === 'apply_patch') {
    const input = typeof args.input === 'string' ? args.input : ''
    const targets = []
    for (const line of input.split(/\r?\n/)) {
      const m = /^\*\*\*\s+(Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/.exec(line)
      if (!m) continue
      const target = resolveTarget(m[2], baseDir)
      if (target && !targets.includes(target)) targets.push(target)
    }
    return targets
  }
  return []
}

export function createMemoryGuard({ core, memoriaDir, ctx, rolePrompts, knowledgeRoles }) {
  return function guard(execution) {
    const name = String(execution?.name ?? '')
    const agent = execution?.agent ?? null
    const identity = detectAgentRole({ agent, ctx, core, rolePrompts, knowledgeRoles })
    const denyTools = core.SHELL_CODE_TOOL_DENY ?? []
    if (identity.role !== 'session' && denyTools.includes(name)) {
      return `AMS 权限：受限角色 ${identity.role} 禁止使用 shell/代码工具 ${name}。`
    }
    if (!WRITE_TOOL_NAMES.includes(name)) return undefined
    let policy
    try {
      policy = core.createWritePolicy({ memoriaDir, role: identity.role, library: identity.library })
    } catch (error) {
      return `AMS 权限策略不可用，拒绝写入：${error?.message ?? error}`
    }
    const baseDir = sessionBaseDir(agent, ctx)
    const targets = extractWriteTargets(name, execution?.arguments, baseDir)
    for (const target of targets) {
      const verdict = policy.checkPath(target)
      if (!verdict.allowed) return `AMS 权限拒绝：${verdict.reason}`
    }
    return undefined
  }
}

// 对已识别出知识 wiki 建库角色的子代理，挂上 tools.restrict 禁掉 shell/代码工具（与 Dreaming 角色一致）。
// 返回 disposer 或在无法挂载时返回 null。
export function restrictSubagentTools({ agent, ctx, core, knowledgeRoles }) {
  const identity = detectAgentRole({ agent, ctx, core, rolePrompts: null, knowledgeRoles })
  if (!identity.restricted) return null
  const deny = core.SHELL_CODE_TOOL_DENY ?? []
  const tools = agent?.ctx?.tools
  if (!tools || typeof tools.restrict !== 'function') return null
  try {
    return tools.restrict({ deny })
  } catch {
    return null
  }
}
