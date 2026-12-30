// DSH 适配器：把 DSH 子代理机制接到共享核心的 hostOps.runRole 上，并从子代理会话汇总真实 token 用量。
import { randomUUID } from 'node:crypto'

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function collectUsageFromSession(session) {
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
  let model = ''
  if (!session) return { usage, model }
  let events = []
  try {
    events = session.snapshotEvents?.() ?? []
  } catch {
    events = []
  }
  for (const ev of events) {
    if (ev?.type !== 'assistant/message') continue
    const data = ev.data ?? {}
    const u = data.usage
    if (u) {
      for (const key of Object.keys(usage)) usage[key] += Number(u[key] ?? 0) || 0
    }
    const source = data.message?.source
    if (source?.provider && source?.model) model = `${source.provider}/${source.model}`
  }
  return { usage, model }
}

// 子代理 settle 后可能立刻从 live sessions/agents 表移除，所以适配器在 session/event 事件流里
// 顺手累计每场会话的 assistant/message.usage，runRole 结束时按 childId 取走（take）。
// 真实适配器开启 onlyWatched：全局 session/event 只累计本角色正在跟踪的子代理 childId，
// 不把主会话等无关会话的 usage 永久堆在内存里（watch/unwatch 由 runRole 维护）。
export function createUsageTracker({ onlyWatched = false } = {}) {
  const map = new Map()
  const watched = new Set()
  const empty = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })
  function ensure(id) {
    let entry = map.get(id)
    if (!entry) {
      entry = { usage: empty(), model: '' }
      map.set(id, entry)
    }
    return entry
  }
  return {
    watch(id) {
      watched.add(String(id))
    },
    unwatch(id) {
      watched.delete(String(id))
    },
    onEvent(session, event) {
      if (!session || !event || event.type !== 'assistant/message') return
      const key = String(session.id)
      if (onlyWatched && !watched.has(key)) return
      const data = event.data ?? {}
      const entry = ensure(key)
      const u = data.usage ?? data.message?.usage
      if (u) {
        for (const key of Object.keys(entry.usage)) entry.usage[key] += Number(u[key] ?? 0) || 0
      }
      const source = data.message?.source
      if (source?.provider && source?.model) entry.model = `${source.provider}/${source.model}`
    },
    peek(id) {
      const entry = map.get(String(id))
      return entry ? { usage: { ...entry.usage }, model: entry.model } : null
    },
    take(id) {
      const key = String(id)
      const entry = map.get(key)
      if (entry) map.delete(key)
      watched.delete(key)
      return entry ?? { usage: empty(), model: '' }
    },
  }
}

// 角色提示词的「系统级注入」登记表：runRole 先按预约的 childId 登记，插件在 agent/created
// 时把角色规则挂成该子代理的系统提示词段落；任务消息只传本次记录路径与批次（与参考件 SYSTEM/USER 分家一致）。
export function createRolePromptRegistry({ denyTools = [], leadDenyTools = [] } = {}) {
  const pending = new Map()
  const byAgent = new Map()
  return {
    reserve(childId, text, meta = {}) {
      pending.set(String(childId), {
        text: String(text),
        dispose: null,
        role: meta.role ?? null,
        library: meta.library ?? null,
        restricted: Boolean(meta.restricted),
      })
    },
    attach(agent) {
      const key = String(agent?.session?.id ?? agent?.id ?? '')
      const entry = pending.get(key)
      if (!entry) return false
      if (entry.dispose) return true
      const prompt = agent?.ctx?.systemPrompt
      if (!prompt || typeof prompt.section !== 'function' || typeof agent?.ctx?.effect !== 'function') return false
      entry.dispose = agent.ctx.effect(
        () => {
          const disposers = []
          disposers.push(prompt.section({ name: 'ams:role', order: 1050, text: () => entry.text, interpolate: false }))
          // 受限角色（Dreaming / 知识 wiki 建库角色）禁用 shell 与代码执行类工具；
          // 用该子代理自己的 ctx.tools.restrict 让工具声明、查找、执行保持一致。
          const denyList = entry.role === 'dreaming-lead' ? leadDenyTools : denyTools
          if (entry.restricted && denyList.length > 0) {
            try {
              const disposer = agent.ctx.tools?.restrict?.({ deny: denyList })
              if (typeof disposer === 'function') disposers.push(disposer)
            } catch {
              // 宿主没有 tools 服务时由 tools.guard 兜底拒绝
            }
          }
          return () => {
            for (const dispose of disposers.reverse()) {
              try {
                dispose?.()
              } catch {
                // ignore
              }
            }
          }
        },
        'ams.role-section()',
      )
      byAgent.set(String(agent?.id ?? key), entry)
      return true
    },
    release(childId) {
      const key = String(childId)
      const entry = pending.get(key)
      if (!entry) return false
      try {
        entry.dispose?.()
      } catch {
        // 清理失败不影响结果
      }
      pending.delete(key)
      for (const [agentId, candidate] of byAgent) {
        if (candidate === entry) byAgent.delete(agentId)
      }
      return true
    },
    peek(childId) {
      return pending.get(String(childId))?.text ?? null
    },
    // 给 tools.guard 用：按 Agent/Session 查它被指派的角色（普通主会话没有登记 → null）。
    policyFor(agent) {
      if (!agent) return null
      const entry = byAgent.get(String(agent.id ?? '')) ?? pending.get(String(agent.session?.id ?? agent.id ?? '')) ?? null
      if (!entry) return null
      return { role: entry.role, library: entry.library, restricted: entry.restricted }
    },
    size() {
      return pending.size
    },
  }
}

export function createRoleRunner({ ctx, anchor, models = {}, log = () => {}, usageTracker = null, rolePrompts = null, onRoleSession = null }) {
  const limit = 8
  let active = 0
  const waiters = []

  async function acquire() {
    if (active < limit) {
      active += 1
      return
    }
    await new Promise((resolve) => waiters.push(resolve))
  }

  function release() {
    const next = waiters.shift()
    if (next) next()
    else active = Math.max(0, active - 1)
  }

  async function startWithRetry(spec, signal) {
    for (let attempt = 0; attempt < 1200; attempt++) {
      if (signal?.aborted) throw new Error('已取消')
      try {
        return await ctx.get('subagents').startActivation(spec)
      } catch (error) {
        const code = String(error?.code ?? '')
        if ((code === 'ACTIVATION_LIMIT_REACHED' || /ACTIVATION_LIMIT_REACHED/.test(String(error?.message ?? ''))) && attempt < 1199) {
          await sleep(500)
          continue
        }
        throw error
      }
    }
    throw new Error('等待子代理并发名额超时')
  }

  return async function runRole(role, prompt, meta = {}) {
    const subagents = ctx.get?.('subagents')
    if (!subagents || typeof subagents.startActivation !== 'function') {
      return { ok: false, output: '', error: 'DSH 的 subagents 服务不可用，无法启动 Dreaming 子代理', usage: null, model: '' }
    }
    const spec = models?.[role]
    const agentOptions = {}
    if (spec && typeof spec === 'object') {
      if (typeof spec.provider === 'string' && typeof spec.model === 'string' && spec.provider && spec.model) {
        agentOptions.provider = spec.provider
        agentOptions.model = spec.model
      }
      if (typeof spec.reasoning_effort === 'string' && spec.reasoning_effort) agentOptions.reasoningEffort = spec.reasoning_effort
      if (typeof spec.max_tokens === 'number' && spec.max_tokens > 0) agentOptions.maxTokens = spec.max_tokens
    }
    await acquire()
    const controller = new AbortController()
    let activation = null
    const reservedChildId = rolePrompts ? randomUUID() : null
    let reserved = false
    try {
      const label = `AMS ${role} ${meta?.recordFile ?? (meta?.batchIndex ? `batch ${meta.batchIndex}` : '')}`.trim()
      if (rolePrompts && reservedChildId) {
        const policyRole = role === 'organizer' ? 'dreaming-organizer' : (role === 'analyzer' ? 'dreaming-analyzer' : (role === 'lead' ? 'dreaming-lead' : role))
        rolePrompts.reserve(reservedChildId, prompt, { role: policyRole, restricted: true })
        reserved = true
      }
      if (reservedChildId) usageTracker?.watch?.(reservedChildId)
      const taskMessage = typeof meta?.taskMessage === 'string' && meta.taskMessage.trim()
        ? meta.taskMessage
        : `请按系统指令完成本次 ${role} 任务，只返回最终结果。`
      activation = await startWithRetry({
        provider: 'spawn',
        label,
        ...(reservedChildId ? { childId: reservedChildId } : {}),
        prompt: [{ type: 'text', text: taskMessage }],
        parent: anchor,
        signal: controller.signal,
        delivery: 'caller',
        ...(Object.keys(agentOptions).length > 0 ? { agentOptions } : {}),
      }, controller.signal)
      // 保留子代理会话对象引用：即使全局事件流没送达/子代理 settle 后已从 live 表移除，
      // 仍能在结束时从该对象的快照里读回真实 token 与模型（修复夜间/无会话锚点时用量记 0 的兜底）。
      let childSessionRef = null
      try {
        const childAgent = ctx.get?.('agents')?.get?.(activation.childId)
        if (childAgent) {
          childSessionRef = childAgent.session ?? null
          if (rolePrompts) rolePrompts.attach(childAgent)
        }
        if (!childSessionRef) childSessionRef = ctx.get?.('sessions')?.get?.(activation.childId) ?? null
      } catch {
        childSessionRef = null
      }
      // 登记 Dreaming 自己的角色子代理会话：选材永远跳过，防止 Dreaming 整理自己造成自循环。
      if (onRoleSession && activation?.childId) {
        try {
          onRoleSession(activation.childId, { role, label })
        } catch (error) {
          log(`AMS：登记角色子代理会话失败：${error?.message ?? error}`)
        }
      }
      let result = null
      let failure = null
      try {
        result = await activation.result
      } catch (error) {
        failure = error
      }
      // 优先用事件流累计器（子代理 settle 后可能已不在 live 表里）；再退回 live 会话日志。
      const tracked = usageTracker?.take?.(activation.childId) ?? null
      const childSession = ctx.get?.('sessions')?.get?.(activation.childId) ?? ctx.get?.('agents')?.get?.(activation.childId)?.session ?? childSessionRef
      const usageInfo = collectUsageFromSession(childSession)
      const trackedTotal = tracked ? Object.values(tracked.usage).reduce((a, b) => a + b, 0) : 0
      const liveTotal = Object.values(usageInfo.usage).reduce((a, b) => a + b, 0)
      const combinedUsage = trackedTotal >= liveTotal ? (tracked?.usage ?? usageInfo.usage) : usageInfo.usage
      const combinedModel = tracked?.model || usageInfo.model
      const fallbackModel = agentOptions.provider && agentOptions.model
        ? `${agentOptions.provider}/${agentOptions.model}`
        : `${role}（继承主理会话当前模型）`
      let output = ''
      let ok = false
      let errorText = ''
      if (!result) {
        errorText = `子代理运行失败：${failure?.message ?? failure ?? '未知错误'}`
      } else {
        output = (result.output ?? []).filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
        ok = result.stopReason === 'completed' && output.trim().length > 0
        if (!ok) {
          errorText = result.diagnostic
            || (result.stopReason === 'completed' ? '子代理没有返回文字结果' : `子代理未正常完成（stopReason=${result.stopReason}）`)
        }
      }
      try {
        await activation.dispose?.()
      } catch (error) {
        log(`AMS：释放子代理失败：${error?.message ?? error}`)
      }
      return { ok, output, error: errorText, usage: combinedUsage, model: combinedModel || fallbackModel }
    } catch (error) {
      if (activation) {
        try {
          await activation.dispose?.()
        } catch {
          // ignore
        }
      }
      return { ok: false, output: '', error: `启动或运行子代理失败：${error?.message ?? error}`, usage: null, model: '' }
    } finally {
      if (reserved && reservedChildId) {
        try {
          rolePrompts.release(reservedChildId)
        } catch {
          // ignore
        }
      }
      if (reservedChildId) usageTracker?.unwatch?.(reservedChildId)
      release()
    }
  }
}
