/**
 * AMS 的 DSH 薄适配器（Host 插件）。
 *
 * 只做六件与 DSH 有关的事：
 * 1. 会话原文镜像（session/created、session/event → Raw materials/会话原文/*.md）；
 * 2. 注入（每会话挂一段 AMS 规则 + MEMORY.md；MEMORY.md 缺失/为空/超限时在提示词里大声报）；
 * 3. 不注册检索工具，直接用 DSH 自带 read/grep/glob；
 * 4. Dreaming 发起：dreaming 工具（手动）+ 每晚定时（仅 dreaming_host 匹配 dsh 时生效）；
 * 5. 设置页/宿主配置（见 client.js 与 README）；
 * 6. 安装与注册（profile 注册指针 + 从共享核心读规则/提示词）。
 *
 * 共享核心逻辑都在 `%USERPROFILE%\.agents\software\ams\lib\*.mjs`，本文件不实现业务规则。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { buildHostNote, buildMemorySection, SECTION_NAME, SECTION_ORDER } from './lib/inject.mjs'
import { createMirror } from './lib/mirror.mjs'
import { createRolePromptRegistry, createRoleRunner, createUsageTracker } from './lib/dreaming-host.mjs'
import { registerAmsRoutes } from './lib/settings.mjs'
import { createMemoryGuard, createKnowledgeWriteTool, restrictSubagentTools, detectAgentRole, readAgentText, messageText } from './lib/guard.mjs'

const require = createRequire(import.meta.url)

export const name = 'ams'
export const inject = ['tools']

export function resolveDshHome(env = process.env, home = homedir()) {
  return env.DSH_HOME && env.DSH_HOME.trim() ? resolve(env.DSH_HOME.trim()) : join(home, '.dsh')
}

export function resolveAmsDir(env = process.env, home = homedir()) {
  return env.AMS_HOME && env.AMS_HOME.trim() ? resolve(env.AMS_HOME.trim()) : join(home, '.agents', 'software', 'ams')
}

export function loadCore(amsDir) {
  const libDir = join(amsDir, 'lib')
  const binDir = join(amsDir, 'bin')
  const names = ['fsutil', 'memo', 'config', 'state', 'select', 'cost', 'git', 'wiki', 'report', 'policy', 'evidence', 'dreaming']
  // Node 的 require(ESM) 有独立的 ESM 模块缓存，单删 require.cache 不会重新读文件；
  // 因此把整套核心 lib（含 bin/wiki_checks.py 确定性检查正本）按内容哈希复制到版本化目录再 require：
  // 内容变了路径就变，热重载即读到新核心。
  const hash = createHash('sha256')
  for (const file of names) {
    hash.update(file)
    hash.update(readFileSync(join(libDir, `${file}.mjs`)))
  }
  hash.update('wiki_checks.py')
  hash.update(readFileSync(join(binDir, 'wiki_checks.py')))
  const key = hash.digest('hex').slice(0, 16)
  const cacheRoot = join(tmpdir(), 'ams-core-cache')
  const genDir = join(cacheRoot, key)
  if (!existsSync(join(genDir, 'dreaming.mjs')) || !existsSync(join(genDir, 'bin', 'wiki_checks.py'))) {
    const staging = `${genDir}.tmp-${process.pid}-${Date.now()}`
    try {
      mkdirSync(join(staging, 'bin'), { recursive: true })
      cpSync(libDir, staging, { recursive: true, filter: (src) => !src.endsWith('.test.mjs') })
      cpSync(join(binDir, 'wiki_checks.py'), join(staging, 'bin', 'wiki_checks.py'))
      renameSync(staging, genDir)
    } catch {
      // 并发激活可能已由另一路建好同一版本目录
      try { rmSync(staging, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
  const core = {}
  for (const file of names) {
    Object.assign(core, require(join(genDir, `${file}.mjs`)))
  }
  return core
}

export function formatDreamingSummary(summary) {
  if (!summary) return 'Dreaming 没有返回结果。'
  if (summary.result === 'no_pending') return summary.message ?? '没有待整理的新会话。'
  if (summary.result === '无效点名') return summary.error ?? '找不到点名的会话。'
  if (summary.result === '非主理宿主') return summary.message
  if (summary.result === '失败') {
    let text = `❌ AMS Dreaming 失败：${summary.error ?? '见失败明细'}`
    if (Array.isArray(summary.failures) && summary.failures.length > 0) {
      text += `\n失败或未处理 ${summary.failures.length} 份：\n${summary.failures.slice(0, 5).map((f) => `- ${f.file}：${f.reason}`).join('\n')}`
    }
    if (summary.reportFile) text += `\n报告：${summary.reportFile}。失败会话次夜同批重试。`
    return text
  }
  let text = `Dreaming ${summary.result}：待整理 ${summary.total} 份，成功 ${summary.success} 份，失败 ${summary.failed} 份；`
    + `organizer ${summary.organizerDone ? '完成' : '未完成'}；_index.md ${summary.indexEntries} 条；`
    + `MEMORY.md ${summary.memory?.lines ?? '?'} 行 / ${summary.memory?.bytes ?? '?'} 字节${summary.memory?.slimmed ? '（本轮触发瘦身）' : ''}；`
    + `预估 ${Number(summary.estimatedCost ?? 0).toFixed(4)} 元 / 实际约 ${Number(summary.actualCost ?? 0).toFixed(4)} 元。`
  if (summary.leadReport && typeof summary.leadReport === 'object') {
    const lr = summary.leadReport
    text += `\nlead 汇报（模型）：期望 ${Number(lr.inputs_expected) || 0} 份，处理 ${Number(lr.inputs_processed) || 0} 份，失败 ${Array.isArray(lr.failures) ? lr.failures.length : 0} 份；organizer ${lr.organized ? '完成' : '未完成'}；_index.md ${lr.index_entries ?? '未知'} 条。`
  }
  if (Array.isArray(summary.failures) && summary.failures.length > 0) {
    text += `\n失败明细：\n${summary.failures.slice(0, 5).map((f) => `- ${f.file}：${f.reason}`).join('\n')}`
  }
  if (summary.reportFile) text += `\n报告：${summary.reportFile}`
  if (summary.notes) text += `\n${summary.notes}`
  return text
}

export function createDreamingTool({ ctx, core, amsDir, hostConfigFile, memoriaDir, logInfo, logError, usageTracker = null, rolePrompts = null, onAnchorDisposed = null }) {
  let busy = false

  async function runDreamingNow({ trigger, onlySessions = null, preferredAgent = null }) {
    if (busy) return { result: '失败', error: '上一轮 Dreaming 还在运行中，请稍后再试。' }
    busy = true
    let anchorHandle = null
    let hostCfg = {}
    try {
      const sys = core.loadSystemConfig(amsDir)
      if (sys.config.dreaming_host !== 'dsh') {
        return { result: '非主理宿主', message: `当前主理宿主是 ${sys.config.dreaming_host}，不在 DSH；请到那边发起记忆整理。` }
      }
      hostCfg = core.loadHostConfig(hostConfigFile)
      const agentsSvc = ctx.get?.('agents')
      // DSH 的子代理必须挂在有运行时归属的 live Agent 下。手动用发起会话；每晚定时挑一个空闲主会话，
      // 没有就挑任一主会话，都没有才临时建一个根 Agent（不能标 origin:'subagent'，否则 subagents.rootOf
      // 会报 "agent has no active runtime owner"）；用完释放并清理空原文。
      let anchor = preferredAgent && agentsSvc?.get?.(preferredAgent.id) ? preferredAgent : null
      const liveAgents = agentsSvc?.list?.() ?? []
      if (!anchor) {
        const main = liveAgents.find((a) => a && a.status === 'idle' && a.session?.header?.origin !== 'subagent')
          ?? liveAgents.find((a) => a && a.session?.header?.origin !== 'subagent')
        anchor = main ?? null
      }
      if (!anchor) {
        if (!agentsSvc || typeof agentsSvc.create !== 'function') throw new Error('DSH agents 服务不可用，无法启动 Dreaming')
        anchorHandle = await agentsSvc.create({ meta: { cwd: homedir() } })
        anchor = anchorHandle.agent
      }
      const liveRunningIds = new Set((agentsSvc?.list?.() ?? []).filter((a) => a?.status === 'running').map((a) => String(a.id)))
      const runRole = createRoleRunner({
        ctx, anchor, models: hostCfg.models ?? {}, log: logInfo, usageTracker, rolePrompts,
        onRoleSession: (childId, meta) => core.recordRoleSession(memoriaDir, childId, meta),
      })
      return await core.runDreaming({
        memoriaDir,
        coreDir: amsDir,
        trigger,
        host: 'dsh',
        systemConfig: sys.config,
        hostConfig: { ...hostCfg, memoria_path: memoriaDir },
        now: new Date(),
        onlySessions,
        liveRunningIds,
        hostOps: { runRole },
        log: logInfo,
      })
    } catch (error) {
      try {
        core.writeFailureReport(memoriaDir, { trigger, host: 'dsh', now: new Date(), error, models: hostCfg.models ?? {} })
      } catch {
        // 报告写不出也不能掩盖原错误
      }
      throw error
    } finally {
      if (anchorHandle) {
        const anchorId = anchorHandle.agent?.id ?? anchor?.id
        try {
          await anchorHandle.dispose()
        } catch (error) {
          logInfo(`AMS：释放临时 Dreaming 锚点会话失败：${error?.message ?? error}`)
        }
        try {
          onAnchorDisposed?.(anchorId)
        } catch {
          // 清理空原文失败不影响结果
        }
      }
      busy = false
    }
  }

  const tool = {
    name: 'dreaming',
    host: 'independent',
    description: '发起 AMS 记忆整理（Dreaming）。用户说「整理一下记忆」时调用。默认不传参数：只处理被普通笔记 `来源会话：` 标注、截至此刻已结束且尚未被 Dreaming 整理过的会话（主会话与子会话同规则；约 20 份一批；每份一个 analyzer 只依据平台机械附带的笔记与原文证据片段核对该场笔记，不要求通读原文；全部完成后 organizer 只从笔记整理一次上层文件）；没有笔记的会话不进自动整理；没有就返回没有待整理的新会话，不做全库体检。只有用户在本次明确点名了会话号或原文文件名时才传 sessions（手动点名不受笔记来源限制）。每晚自动整理由插件自己安排，不要用 schedule 工具另建。',
    parameters: {
      type: 'object',
      properties: {
        sessions: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：只整理点名的会话号或原文文件名（用户明确点名时才填）',
        },
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args, exec) {
      if (busy) return '上一轮 Dreaming 还在运行中，请稍后再试。'
      let sys
      try {
        sys = core.loadSystemConfig(amsDir)
      } catch (error) {
        logError(`AMS：读取共享系统配置失败：${error?.message ?? error}`)
        return `❌ AMS 读取共享系统配置失败：${error?.message ?? error}`
      }
      if (sys.config.dreaming_host !== 'dsh') {
        return `当前主理宿主是 ${sys.config.dreaming_host}，不在 DSH；请到那边发起记忆整理。`
      }
      try {
        const only = Array.isArray(args?.sessions) ? args.sessions.map((s) => String(s).trim()).filter(Boolean) : null
        const summary = await runDreamingNow({ trigger: 'manual', onlySessions: only && only.length > 0 ? only : null, preferredAgent: exec?.agent ?? null })
        if (summary.result === '失败' || summary.result === '部分失败') logError(`AMS Dreaming ${summary.result}：${summary.error ?? summary.notes ?? ''}`)
        return formatDreamingSummary(summary)
      } catch (error) {
        logError(`AMS Dreaming 手动运行失败：${error?.message ?? error}`)
        return `❌ AMS Dreaming 运行失败：${error?.message ?? error}。请告诉用户；详情见 Dreaming/reports/ 最新报告。`
      }
    },
  }

  return { tool, runDreamingNow, isBusy: () => busy }
}

export function apply(ctx) {
  const amsDir = resolveAmsDir()
  const dshHome = resolveDshHome()
  const hostConfigFile = join(dshHome, 'ams', 'config.json')
  const logInfo = (message) => {
    try {
      ctx.logger?.info?.(String(message))
    } catch {
      // ignore
    }
  }
  const logWarn = (message) => {
    try {
      ctx.logger?.warn?.(String(message))
    } catch {
      // ignore
    }
  }
  const logError = (message) => {
    try {
      ctx.logger?.error?.(String(message))
    } catch {
      // ignore
    }
  }

  const core = loadCore(amsDir)
  // 加载时严格读核心规则：缺失、为空或不可读直接抛错，让插件激活失败并标红。
  let rulesCache = ''
  {
    const file = join(amsDir, 'rules', 'usage.md')
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      throw new Error(`AMS 核心规则缺失或不可读：${file}（请确认已把 core/ 装到 ${amsDir}）`)
    }
    if (!text.trim()) throw new Error(`AMS 核心规则为空：${file}`)
    rulesCache = text
  }
  const rulesText = () => {
    try {
      const text = readFileSync(join(amsDir, 'rules', 'usage.md'), 'utf8')
      if (text.trim()) rulesCache = text
    } catch {
      // 运行中读失败保留上一份能用的规则
    }
    return rulesCache
  }

  const sysInfo = core.loadSystemConfig(amsDir)
  for (const warning of sysInfo.warnings) logWarn(`AMS 共享系统配置：${warning}`)
  let hostConfig
  try {
    hostConfig = core.loadHostConfig(hostConfigFile)
  } catch (error) {
    throw new Error(`AMS 宿主配置错误：${error?.message ?? error}`)
  }
  const memoriaDir = hostConfig.memoria_path
  if (!existsSync(memoriaDir)) {
    throw new Error(`AMS 记忆实例目录不存在：${memoriaDir}（请先按 README 把 memoria-template 复制到该位置，且不要覆盖已有目录）`)
  }

  const attachmentsFacade = {
    imageHostPath: (ref) => ctx.get?.('attachments')?.imageHostPath?.(ref),
    fileHostPath: (ref) => ctx.get?.('attachments')?.fileHostPath?.(ref),
  }
  const mirror = createMirror({
    core,
    memoriaDir,
    labels: hostConfig.labels,
    profile: process.env.DSH_PROFILE || 'desktop',
    attachments: attachmentsFacade,
    log: logWarn,
  })
  const usageTracker = createUsageTracker({ onlyWatched: true })
  const rolePrompts = createRolePromptRegistry({ denyTools: core.SHELL_CODE_TOOL_DENY, leadDenyTools: core.LEAD_DENY_TOOLS })
  const knowledgeRoles = new Map()

  // 权限守门：write/edit/apply_patch 按角色纯策略拒绝；受限角色禁 shell/代码工具（DSH 专有 API 只在本适配器层）。
  if (typeof ctx.tools?.guard === 'function') {
    const guard = createMemoryGuard({ core, memoriaDir, ctx, rolePrompts, knowledgeRoles })
    ctx.effect(() => ctx.tools.guard(guard))
  }
  // 知识 wiki 建库角色专用写工具：写完立即读回校验最多 3 轮（V-30）。
  const knowledgeWriteTool = createKnowledgeWriteTool({ ctx, core, memoriaDir, rolePrompts, knowledgeRoles, logError })
  ctx.effect(() => ctx.tools.register(knowledgeWriteTool))

  const sectionText = () => {
    try {
      // 后台自愈：MEMORY.md 超限/丢失/为空时安静恢复上一版或瘦身写回，不向对话或用户显示异常提示。
      try {
        core.selfHealMemory?.(memoriaDir)
      } catch {
        // 自愈失败也不能拖垮注入
      }
      const section = buildMemorySection({
        coreDir: amsDir,
        core,
        memoriaDir,
        rulesTemplate: rulesText(),
        hostNote: buildHostNote(memoriaDir, amsDir),
      })
      return section
    } catch (error) {
      const message = `AMS 记忆注入失败：${error?.message ?? error}`
      logError(message)
      return `> ⚠️ ${message}。本次没有加载记忆规则或索引；请立即向用户报告此错误。`
    }
  }

  const mounted = new Map()
  const restrictions = new Map()
  const knowledgePromptRoles = new Set(['extractor', 'resolver', 'analyzer', 'organizer'])
  function loadKnowledgeRolePrompt(role, library) {
    const short = String(role ?? '').replace(/^knowledge-/, '')
    if (!knowledgePromptRoles.has(short)) return ''
    const file = join(amsDir, 'prompts', `knowledge-${short}.md`)
    try {
      const raw = readFileSync(file, 'utf8')
      if (!raw.trim()) {
        logError(`AMS 知识 wiki 角色提示词为空：${file}`)
        return ''
      }
      return raw.replaceAll('{{MEMORIA_PATH}}', memoriaDir).replaceAll('{{KNOWLEDGE_LIBRARY}}', String(library ?? '')).trim()
    } catch (error) {
      logError(`AMS 知识 wiki 角色提示词缺失或不可读：${file}（${error?.message ?? error}）`)
      return ''
    }
  }
  // 知识 wiki 角色子代理：从任务消息的机械标记识别角色与库名，挂固定角色系统提示词（ams:role）并撤掉误挂的通用记忆段。
  // 由 agent/inbox/inserted（任务消息入箱、首次组装提示词之前）或 session/event（兜底）触发；主会话与普通无标记子代理不受影响。
  const activateKnowledgeRole = (agent, explicitText = '') => {
    if (!agent) return false
    if (agent.session?.header?.origin !== 'subagent') return false
    let identity = { role: 'session', library: null, restricted: false }
    try {
      identity = detectAgentRole({ agent, ctx, core, rolePrompts, knowledgeRoles })
    } catch {
      // ignore
    }
    let marker = null
    try {
      marker = core.parseKnowledgeRoleMarker?.(explicitText || readAgentText(agent, ctx)) ?? null
    } catch {
      marker = null
    }
    const role = marker?.role ?? (String(identity.role).startsWith('knowledge-') ? identity.role : '')
    const library = marker?.library ?? identity.library ?? ''
    if (!role || !String(role).startsWith('knowledge-')) return false
    const key = String(agent.session?.id ?? agent.id ?? '')
    const guardKey = String(agent.id ?? key)
    knowledgeRoles.set(guardKey, { role, library })
    if (key !== guardKey) knowledgeRoles.set(key, { role, library })
    // 角色子代理只挂角色系统提示词：若创建时任务消息还没到而误挂了通用 ams:memory 段，这里撤掉。
    const disposeMemory = mounted.get(guardKey)
    if (typeof disposeMemory === 'function') {
      try { disposeMemory() } catch { /* ignore */ }
      mounted.delete(guardKey)
    }
    const existing = rolePrompts.policyFor(agent)
    if (existing && (existing.role !== role || existing.library !== library)) {
      try { rolePrompts.release(key) } catch { /* ignore */ }
    }
    const same = existing && existing.role === role && existing.library === library
    if (!same) {
      const text = loadKnowledgeRolePrompt(role, library)
      if (text) {
        rolePrompts.reserve(key, text, { role, library, restricted: true })
        try {
          rolePrompts.attach(agent)
        } catch (error) {
          logWarn(`AMS：挂接知识 wiki 角色提示词失败：${error?.message ?? error}`)
        }
      }
    }
    if (!restrictions.has(guardKey) && !rolePrompts.policyFor(agent)) {
      try {
        const dispose = restrictSubagentTools({ agent, ctx, core, knowledgeRoles })
        if (typeof dispose === 'function') restrictions.set(guardKey, dispose)
      } catch {
        // tools.guard 兜底拒绝
      }
    }
    return true
  }
  const attach = (agent) => {
    if (!agent || mounted.has(agent.id)) return
    // 只有普通会话挂「通用记忆规则＋宿主接口＋MEMORY.md」段。
    // 角色子代理（Dreaming lead/analyzer/organizer、知识 wiki 建库角色）只应拿到自己的角色系统提示词：
    // 之前无条件全体挂 ams:memory 导致子代理共用普通会话 usage、lead 还拿到 MEMORY.md，已由 C-02 登记修正。
    let identity = { role: 'session', library: null, restricted: false }
    try {
      identity = detectAgentRole({ agent, ctx, core, rolePrompts, knowledgeRoles })
    } catch {
      identity = { role: 'session', library: null, restricted: false }
    }
    if (identity.role === 'session') {
      const prompt = agent.ctx?.systemPrompt
      if (!prompt || typeof prompt.section !== 'function') return
      const dispose = agent.ctx.effect(
        () => prompt.section({ name: SECTION_NAME, order: SECTION_ORDER, text: () => sectionText(), interpolate: false }),
        'ams.memory-section()',
      )
      mounted.set(agent.id, dispose)
    } else if (String(identity.role).startsWith('knowledge-')) {
      try {
        activateKnowledgeRole(agent)
      } catch (error) {
        logWarn(`AMS：挂接知识 wiki 角色提示词失败：${error?.message ?? error}`)
      }
    }
    if (!String(identity.role).startsWith('knowledge-')) {
      try {
        const restrictDispose = restrictSubagentTools({ agent, ctx, core, knowledgeRoles })
        if (typeof restrictDispose === 'function') restrictions.set(agent.id, restrictDispose)
      } catch {
        // 知识 wiki 建库角色的工具限制失败时由 tools.guard 兜底
      }
    }
  }

  const offAgentCreated = ctx.on('agent/created', ({ agent }) => {
    try {
      attach(agent)
      try {
        rolePrompts.attach(agent)
      } catch (error) {
        logWarn(`AMS：挂接子代理角色提示词失败：${error?.message ?? error}`)
      }
      mirror.attachAgent(agent)
    } catch (error) {
      logWarn(`AMS：挂接新会话失败：${error?.message ?? error}`)
    }
  })
  const offAgentDisposed = ctx.on('agent/disposed', ({ agent }) => {
    const guardKey = String(agent?.id ?? '')
    if (knowledgeRoles.has(guardKey)) {
      try {
        rolePrompts.release(String(agent?.session?.id ?? guardKey))
        if (agent?.session?.id) rolePrompts.release(guardKey)
      } catch {
        // ignore
      }
      knowledgeRoles.delete(guardKey)
      if (agent?.session?.id) knowledgeRoles.delete(String(agent.session.id))
    }
    const dispose = mounted.get(agent?.id)
    if (dispose) {
      dispose()
      mounted.delete(agent.id)
    }
    const restrictDispose = restrictions.get(agent?.id)
    if (typeof restrictDispose === 'function') {
      try { restrictDispose() } catch { /* ignore */ }
      restrictions.delete(agent.id)
    }
  })
  const offAgentInboxInserted = ctx.on('agent/inbox/inserted', (payload = {}) => {
    try {
      activateKnowledgeRole(payload.agent, messageText(payload.message))
    } catch (error) {
      logWarn(`AMS：识别知识 wiki 角色失败：${error?.message ?? error}`)
    }
  })
  const offSessionCreated = ctx.on('session/created', (session) => {
    try {
      mirror.ensureSession(session)
    } catch (error) {
      logWarn(`AMS：建立会话原文失败：${error?.message ?? error}`)
    }
  })
  const offSessionEvent = ctx.on('session/event', (session, event) => {
    try {
      mirror.onSessionEvent(session, event)
    } catch (error) {
      logWarn(`AMS：写入会话原文失败：${error?.message ?? error}`)
    }
    try {
      usageTracker.onEvent(session, event)
    } catch {
      // 用量统计失败不拖垮原文镜像
    }
    if (event?.type === 'user/message') {
      try {
        const agent = ctx.get?.('agents')?.get?.(session?.id)
        if (agent) activateKnowledgeRole(agent, messageText({ content: event?.data?.content }))
      } catch {
        // 知识 wiki 角色识别失败不拖垮原文镜像
      }
    }
  }, { global: true })

  // 热重载不会给已存在的会话发 agent/created，补挂一次。
  try {
    for (const agent of ctx.get?.('agents')?.list?.() ?? []) {
      attach(agent)
      try {
        rolePrompts.attach(agent)
      } catch {
        // 热重载补挂失败不拖垮插件
      }
      mirror.attachAgent(agent)
    }
    for (const session of ctx.get?.('sessions')?.list?.() ?? []) {
      mirror.ensureSession(session)
    }
  } catch (error) {
    logWarn(`AMS：补挂已存在会话失败：${String(error?.message ?? error)}`)
  }

  // Dreaming 发起（手动工具 + 每晚定时）。
  const dreaming = createDreamingTool({
    ctx, core, amsDir, hostConfigFile, memoriaDir, logInfo, logError, usageTracker, rolePrompts,
    onAnchorDisposed: (anchorId) => mirror.removeIfEmpty(anchorId),
  })
  ctx.effect(() => ctx.tools.register(dreaming.tool))

  // AMS 设置页的宿主接口（只在有 Web 服务的组合里挂；无 Web 时插件照常工作）。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (hostCtx) => {
      hostCtx.effect(() => registerAmsRoutes(hostCtx.webServer, { core, amsDir, hostConfigFile, memoriaDir, logError }))
    })
  }

  let nightlyBusy = false
  async function nightTick() {
    if (nightlyBusy || dreaming.isBusy()) return
    let sys
    try {
      sys = core.loadSystemConfig(amsDir)
    } catch (error) {
      logError(`AMS 定时检查读取配置失败：${error?.message ?? error}`)
      return
    }
    if (sys.config.dreaming_host !== 'dsh') return
    let stateInfo
    try {
      stateInfo = core.readState(memoriaDir)
    } catch (error) {
      logError(`AMS 定时检查读取状态失败：${error?.message ?? error}`)
      return
    }
    const now = new Date()
    if (!core.isNightlyDue(now, sys.config.nightly_time, stateInfo.state.last_nightly_date)) return
    nightlyBusy = true
    try {
      stateInfo.state.last_nightly_date = core.localDateOf(now)
      core.writeState(memoriaDir, stateInfo.state)
      const summary = await dreaming.runDreamingNow({ trigger: 'nightly', onlySessions: null, preferredAgent: null })
      if (summary.result === '失败' || summary.result === '部分失败') logError(`AMS 每晚 Dreaming ${summary.result}：${summary.error ?? summary.notes ?? ''}`)
      else if (summary.result === '成功') logInfo(`AMS 每晚 Dreaming 成功：${summary.reportFile ?? ''}`)
    } catch (error) {
      logError(`AMS 每晚 Dreaming 运行失败：${error?.message ?? error}`)
    } finally {
      nightlyBusy = false
    }
  }
  const timer = setInterval(() => {
    void nightTick()
  }, 30_000)
  timer.unref?.()
  const bootTimer = setTimeout(() => {
    void nightTick()
  }, 5_000)
  bootTimer.unref?.()

  return () => {
    clearInterval(timer)
    clearTimeout(bootTimer)
    offAgentCreated()
    offAgentDisposed()
    offAgentInboxInserted()
    offSessionCreated()
    offSessionEvent()
    for (const dispose of mounted.values()) dispose()
    mounted.clear()
    for (const dispose of restrictions.values()) {
      try { dispose() } catch { /* ignore */ }
    }
    restrictions.clear()
  }
}
