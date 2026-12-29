// DSH 适配器：把 DSH 子代理机制接到共享核心的 hostOps.runRole 上，并从子代理会话汇总真实 token 用量。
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
export function createUsageTracker() {
  const map = new Map()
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
    onEvent(session, event) {
      if (!session || !event || event.type !== 'assistant/message') return
      const data = event.data ?? {}
      const entry = ensure(String(session.id))
      const u = data.usage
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
      return entry ?? { usage: empty(), model: '' }
    },
  }
}

export function createRoleRunner({ ctx, anchor, models = {}, log = () => {}, usageTracker = null }) {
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
    try {
      const label = `AMS ${role} ${meta?.recordFile ?? (meta?.batchIndex ? `batch ${meta.batchIndex}` : '')}`.trim()
      activation = await startWithRetry({
        provider: 'spawn',
        label,
        prompt: [{ type: 'text', text: prompt }],
        parent: anchor,
        signal: controller.signal,
        delivery: 'caller',
        ...(Object.keys(agentOptions).length > 0 ? { agentOptions } : {}),
      }, controller.signal)
      let result = null
      let failure = null
      try {
        result = await activation.result
      } catch (error) {
        failure = error
      }
      // 优先用事件流累计器（子代理 settle 后可能已不在 live 表里）；再退回 live 会话日志。
      const tracked = usageTracker?.take?.(activation.childId) ?? null
      const childSession = ctx.get?.('sessions')?.get?.(activation.childId) ?? ctx.get?.('agents')?.get?.(activation.childId)?.session ?? null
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
      release()
    }
  }
}
