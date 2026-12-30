// AMS 共享核心：Dreaming 平台/引擎。
// lead 是模型子代理（prompts/lead.md）：不读会话记录、不改记忆，只写工作流并汇报结果；
// 平台负责选材 → 预算闸 → git 备份 → 调 lead 规划 → 按工作流运行 analyzer/organizer → 机械检查 → 状态落盘 → 报告。
// 真正调模型、起子代理由宿主适配器通过 hostOps.runRole 提供；本文件不绑定任何宿主或模型。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { atomicWriteFile, cleanupStaleTemps, ensureDir, readTextIfExists } from './fsutil.mjs'
import { memoryFile, readMemory, selfHealMemory } from './memo.mjs'
import { readState, writeState, setSessionStatus } from './state.mjs'
import { selectPending } from './select.mjs'
import { estimateRun, actualCost, modelLabel, estimateAnalyzerRecord, estimateOrganizer } from './cost.mjs'
import { gitBackup } from './git.mjs'
import { lintNotes, lintWiki } from './wiki.mjs'
import { writeReport, modelLabels } from './report.mjs'
import { noteFilesBySession, prepareAnalyzerContext, buildAnalyzerTaskBody } from './evidence.mjs'

export const BATCH_SIZE = 20

export function fillTemplate(template, vars) {
  let out = template
  for (const [key, value] of Object.entries(vars)) out = out.replaceAll(`{{${key}}}`, String(value))
  return out
}

export function outputText(output) {
  if (typeof output === 'string') return output
  if (Array.isArray(output)) {
    return output
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
  }
  return ''
}

// organizer 约定最终只返回单行 JSON：{"index_entries": n, "changes": [...]}
export function parseOrganizerJson(output) {
  const text = outputText(output).trim()
  if (!text) return null
  const candidates = [text]
  for (const line of text.split(/\r?\n/).reverse()) {
    const trimmed = line.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      candidates.push(trimmed)
      break
    }
  }
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && Number.isFinite(parsed.index_entries) && Array.isArray(parsed.changes)) return parsed
    } catch {
      // 试下一个候选
    }
  }
  return null
}

// 从模型输出里尽力解析一个 JSON 对象（整段 / 最后一行 / 首尾花括号切片）。
export function parseJsonObject(output) {
  const text = outputText(output).trim()
  if (!text) return null
  const candidates = [text]
  for (const line of text.split(/\r?\n/).reverse()) {
    const trimmed = line.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      candidates.push(trimmed)
      break
    }
  }
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // 试下一个候选
    }
  }
  return null
}

// 校验 lead 写出的工作流：只使用本轮记录且每份恰好一次、每批 ≤20、organizer 恰好一次并给出任务消息。
export function validateLeadPlan(plan, records, batchSize = BATCH_SIZE) {
  if (!plan || !Array.isArray(plan.batches) || plan.batches.length === 0) return { ok: false, error: 'lead 工作流缺少非空的 batches' }
  const byKey = new Map()
  for (const rec of records) {
    // lead 可能按提示里的完整路径、文件名或会话号回填 recordFile，都认。
    for (const key of [rec.name, rec.sessionId, rec.file]) if (key && !byKey.has(key)) byKey.set(key, rec)
  }
  const used = new Set()
  const batches = []
  for (const [bi, rawBatch] of plan.batches.entries()) {
    const list = Array.isArray(rawBatch) ? rawBatch : (rawBatch && Array.isArray(rawBatch.analyzers) ? rawBatch.analyzers : null)
    if (!list || list.length === 0) return { ok: false, error: `lead 工作流第 ${bi + 1} 批为空或格式不对` }
    if (list.length > batchSize) return { ok: false, error: `lead 工作流第 ${bi + 1} 批超过上限 ${batchSize} 份` }
    const tasks = []
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') return { ok: false, error: `lead 工作流第 ${bi + 1} 批有条目不是对象` }
      const key = String(raw.recordFile ?? raw.sessionId ?? '').trim()
      const rec = byKey.get(key)
      if (!rec) return { ok: false, error: `lead 工作流引用了未知记录：${key || '（空）'}` }
      if (used.has(rec.sessionId)) return { ok: false, error: `lead 工作流重复分配记录：${rec.name}` }
      const message = typeof raw.taskMessage === 'string' ? raw.taskMessage.trim() : ''
      if (!message) return { ok: false, error: `lead 工作流缺少 ${rec.name} 的任务消息` }
      used.add(rec.sessionId)
      tasks.push({ rec, taskMessage: message })
    }
    batches.push(tasks)
  }
  const missing = records.filter((rec) => !used.has(rec.sessionId))
  if (missing.length > 0) return { ok: false, error: `lead 工作流漏掉记录：${missing.map((rec) => rec.name).join('、')}` }
  const organizer = plan.organizer
  const organizerTask = typeof organizer === 'string' ? organizer.trim() : (organizer && typeof organizer.taskMessage === 'string' ? organizer.taskMessage.trim() : '')
  if (!organizerTask) return { ok: false, error: 'lead 工作流缺少 organizer.taskMessage' }
  return { ok: true, batches, organizerTask }
}

// lead 阶段二汇报只认参考件约定的六个字段形状；形状不对只记汇报失败，不影响已完成的整理。
export function validateLeadReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return { ok: false, error: '不是 JSON 对象' }
  if (!Number.isFinite(report.inputs_expected) || !Number.isFinite(report.inputs_processed)) return { ok: false, error: '缺少数字字段 inputs_expected/inputs_processed' }
  if (!Array.isArray(report.failures)) return { ok: false, error: 'failures 必须是数组' }
  if (typeof report.organized !== 'boolean') return { ok: false, error: 'organized 必须是布尔值' }
  if (!(report.index_entries === null || Number.isFinite(report.index_entries))) return { ok: false, error: 'index_entries 必须是数字或 null' }
  if (!Array.isArray(report.changes)) return { ok: false, error: 'changes 必须是数组' }
  return { ok: true, error: '' }
}

function memorySummary(memoriaDir) {
  const m = readMemory(memoriaDir)
  return { lines: m.lines, bytes: m.bytes, ok: m.ok, status: m.status }
}

function listFilesRecursive(root, dir = root, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) listFilesRecursive(root, full, out)
    else out.push(full.slice(root.length + 1).replaceAll('\\', '/'))
  }
  return out
}

// no-prose/结构兜底：受保护层（本批原文、可选 MEMORY.md）在角色运行前后做内容快照。
// Memory notes/ 与 Memory wiki/ 一样允许 Dreaming 校验、更新、合并；原文是底账，绝不允许角色改写。
// 角色越权改写了受保护文件时，确定性恢复原内容并返回违规清单，由引擎记该批失败（不靠提示词自觉）。
function snapshotProtected(memoriaDir, rawFiles, { includeMemory = true } = {}) {
  const entries = []
  for (const file of rawFiles ?? []) {
    entries.push({ file, label: `Raw materials/会话原文/${basename(file)}`, content: readFileSync(file) })
  }
  if (includeMemory) {
    const memFile = memoryFile(memoriaDir)
    if (existsSync(memFile)) entries.push({ file: memFile, label: 'MEMORY.md', content: readFileSync(memFile) })
  }
  return entries
}

function checkProtected(snapshot) {
  const violations = []
  for (const entry of snapshot) {
    let current = null
    try {
      current = readFileSync(entry.file)
    } catch {
      current = null
    }
    if (current && current.equals(entry.content)) continue
    violations.push(entry.label)
    try {
      atomicWriteFile(entry.file, entry.content.toString('utf8'))
    } catch {
      // 恢复失败也保留违规清单，由引擎报警
    }
  }
  return violations
}

function addUsage(usageByModel, result, role, models) {
  const label = result?.model || modelLabel(models?.[role], role)
  const prev = usageByModel[label] ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
  for (const key of Object.keys(prev)) prev[key] += Number(result?.usage?.[key] ?? 0) || 0
  usageByModel[label] = prev
}

function cleanError(error, max = 300) {
  return String(error?.message ?? error ?? '未知错误').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function writeFailureReport(memoriaDir, { trigger, host, now, error, models = {}, total = 0, failures = [] }) {
  try {
    const m = memorySummary(memoriaDir)
    let indexEntries = 0
    try {
      indexEntries = lintWiki(memoriaDir).entries
    } catch {
      // 报告里的计数失败不掩盖原错误
    }
    const { file } = writeReport(memoriaDir, {
      trigger,
      host,
      result: '失败',
      total,
      success: 0,
      failed: failures.length || total,
      failures: failures.length ? failures : [{ file: '（整轮）', reason: cleanError(error), retry: true }],
      organizerDone: false,
      indexEntries,
      memoryBefore: m,
      memoryAfter: m,
      slimmed: false,
      changes: [],
      estimatedCost: 0,
      actualCost: 0,
      usageByModel: {},
      models: modelLabels(models),
      notes: `本轮失败：${cleanError(error)}。${failures.length || total ? '待整理会话保持待重试，次夜同批重试。' : ''}`,
    }, now)
    return { file }
  } catch {
    return null
  }
}

export async function runDreaming(options) {
  const {
    memoriaDir,
    coreDir,
    trigger = 'manual',
    host = 'dsh',
    systemConfig = {},
    hostConfig = {},
    now = new Date(),
    onlySessions = null,
    liveRunningIds = new Set(),
    hostOps,
    log = () => {},
  } = options ?? {}
  if (!memoriaDir) throw new Error('runDreaming 缺少 memoriaDir')
  if (!coreDir) throw new Error('runDreaming 缺少 coreDir')
  if (!hostOps || typeof hostOps.runRole !== 'function') throw new Error('runDreaming 缺少 hostOps.runRole')

  ensureDir(memoriaDir)
  cleanupStaleTemps(memoriaDir)
  try {
    selfHealMemory(memoriaDir)
  } catch {
    // 后台自愈失败不挡运行；organizer 阶段仍会做确定性校验
  }
  const models = hostConfig.models ?? {}
  const cap = Number(systemConfig.budget_cap_cny ?? 40)
  let stateInfo
  try {
    stateInfo = readState(memoriaDir)
  } catch (error) {
    writeFailureReport(memoriaDir, { trigger, host, now, error, models })
    return { result: '失败', error: cleanError(error), reportFile: null }
  }
  const { state, dirty } = stateInfo
  if (dirty) writeState(memoriaDir, state)

  const selection = selectPending({ memoriaDir, state, liveRunningIds, onlySessions })
  if (selection.missing.length > 0) {
    return { result: '无效点名', error: `找不到这些会话：${selection.missing.join('、')}` }
  }
  const selected = selection.selected
  if (selected.length === 0) {
    return {
      result: 'no_pending',
      noPending: true,
      message: selection.skippedRunning.length > 0
        ? '没有待整理的新会话（仍在运行中的会话已跳过，结束后下一次会自动纳入）。'
        : '没有待整理的新会话。',
      skippedRunning: selection.skippedRunning,
    }
  }

  // 2026-12-31：analyzer 的整理对象是「本场已有笔记」，原文只按笔记关键词机械检索出证据片段随任务消息附上。
  const noteFilesMap = noteFilesBySession(memoriaDir)
  const preparedContexts = new Map()
  for (const rec of selected) {
    preparedContexts.set(rec.sessionId, prepareAnalyzerContext({
      memoriaDir,
      rec,
      noteFiles: noteFilesMap.get(rec.sessionId) ?? [],
    }))
  }
  const records = selected.map((rec) => ({
    ...rec,
    bytes: rec.bytes,
    workBytes: preparedContexts.get(rec.sessionId).workBytes,
  }))
  const memoryBefore = memorySummary(memoriaDir)
  let lintBefore = { entries: 0 }
  try {
    lintBefore = lintWiki(memoriaDir)
  } catch {
    // 无 wiki 时不挡
  }
  const estimate = estimateRun({ records, models, batchSize: BATCH_SIZE })

  // 预算闸：运行前预估超出封顶就不运行。
  if (estimate.total > cap) {
    const failures = records.map((rec) => ({ file: rec.name, reason: `预算闸挡下，未运行（预估 ${estimate.total.toFixed(4)} 元 > 封顶 ${cap} 元）` }))
    const report = writeReport(memoriaDir, {
      trigger,
      host,
      result: '失败',
      total: records.length,
      success: 0,
      failed: records.length,
      failures,
      organizerDone: false,
      indexEntries: lintBefore.entries ?? 0,
      memoryBefore,
      memoryAfter: memoryBefore,
      slimmed: false,
      changes: [],
      estimatedCost: estimate.total,
      actualCost: 0,
      usageByModel: {},
      models: modelLabels(models),
      notes: `预算闸挡下：整轮预估 ${estimate.total.toFixed(4)} 元超过封顶 ${cap} 元，本轮未运行；${records.length} 份会话留待下次。`,
    }, now)
    return { result: '失败', budgetBlocked: true, reportFile: report.file, total: records.length, success: 0, failed: records.length, failures, message: `预算闸挡下：预估 ${estimate.total.toFixed(4)} 元 > 封顶 ${cap} 元，本轮未运行。` }
  }

  let leadTemplate
  let analyzerTemplate
  let organizerTemplate
  try {
    leadTemplate = readFileSync(join(coreDir, 'prompts', 'lead.md'), 'utf8')
    analyzerTemplate = readFileSync(join(coreDir, 'prompts', 'analyzer.md'), 'utf8')
    organizerTemplate = readFileSync(join(coreDir, 'prompts', 'organizer.md'), 'utf8')
    if (!leadTemplate.trim() || !analyzerTemplate.trim() || !organizerTemplate.trim()) throw new Error('提示词模板为空')
  } catch (error) {
    const report = writeReport(memoriaDir, {
      trigger,
      host,
      result: '失败',
      total: records.length,
      success: 0,
      failed: records.length,
      failures: records.map((rec) => ({ file: rec.name, reason: `读取角色提示词失败：${cleanError(error)}` })),
      organizerDone: false,
      indexEntries: lintBefore.entries ?? 0,
      memoryBefore,
      memoryAfter: memoryBefore,
      slimmed: false,
      changes: [],
      estimatedCost: estimate.total,
      actualCost: 0,
      usageByModel: {},
      models: modelLabels(models),
      notes: `核心提示词缺失或为空，本轮未运行：${cleanError(error)}`,
    }, now)
    return { result: '失败', error: `读取角色提示词失败：${cleanError(error)}`, reportFile: report.file }
  }

  // 每次运行前本地 git 提交（跑前干净状态）；失败则本轮不运行并大声报。
  let gitInfo
  try {
    gitInfo = gitBackup(memoriaDir, { now })
  } catch (error) {
    const reason = `运行前本地 git 备份失败：${cleanError(error)}`
    const report = writeReport(memoriaDir, {
      trigger,
      host,
      result: '失败',
      total: records.length,
      success: 0,
      failed: records.length,
      failures: records.map((rec) => ({ file: rec.name, reason })),
      organizerDone: false,
      indexEntries: lintBefore.entries ?? 0,
      memoryBefore,
      memoryAfter: memoryBefore,
      slimmed: false,
      changes: [],
      estimatedCost: estimate.total,
      actualCost: 0,
      usageByModel: {},
      models: modelLabels(models),
      notes: `${reason}；本轮未运行，会话保持待整理。`,
    }, now)
    return { result: '失败', error: reason, reportFile: report.file, failures: records.map((rec) => ({ file: rec.name, reason })) }
  }

  const usageByModel = {}
  const roleModelLabels = {}
  let success = 0
  const failures = []
  let organizerDone = false
  let budgetStoppedAt = null
  const changes = []
  let indexEntries = lintBefore.entries ?? 0
  let rows = 0
  let bytes = 0
  let slimmed = false
  let spent = 0

  async function callRole(role, prompt, meta) {
    let result
    try {
      result = await hostOps.runRole(role, prompt, meta)
    } catch (error) {
      result = { ok: false, error: cleanError(error), output: '', usage: null }
    }
    if (!result || typeof result !== 'object') result = { ok: false, error: '子代理返回为空', output: '', usage: null }
    addUsage(usageByModel, result, role, models)
    if (result?.model && String(result.model).trim()) roleModelLabels[role] = String(result.model).trim()
    log(`[AMS] ${role} #${meta?.index ?? meta?.batchIndex ?? ''} ${result.ok ? '完成' : `失败：${cleanError(result.error)}`}`)
    return result
  }

  // Lead 规划阶段：lead 是模型子代理，不读记录、不改记忆，只写出工作流 JSON；平台校验后按工作流执行。
  const leadSystem = fillTemplate(leadTemplate, { MEMORIA_PATH: memoriaDir })
  const leadPlanTask = [
    '本次任务（阶段一：规划工作流）：',
    `- 记忆目录：${memoriaDir}`,
    '- 可用角色：analyzer（每份有来源笔记的会话配一个，拿平台机械检索出的原文证据片段核对该场已有笔记，完成后返回 summary；不要求通读全文）；organizer（所有 analyzer 完成后整理一次上层文件，返回一行 JSON；不读原文）',
    `- 本轮待处理记录：共 ${records.length} 份（请按每组约 20 份分批；批内 analyzer 并行；所有批次 analyzer 全部完成后 organizer 只跑一次）`,
    ...records.map((rec) => `  - 记录文件：${rec.file}（文件名 ${rec.name}，会话号 ${rec.sessionId}）`),
    '请按系统指令只返回规定的一行 JSON 工作流（batches + organizer），不要亲自读取记录、不要改文件、不要自己调用角色。',
  ].join('\n')
  const leadPlanResult = await callRole('lead', leadSystem, { phase: 'plan', index: 'lead-plan', taskMessage: leadPlanTask })
  const leadPlanParsed = leadPlanResult.ok ? parseJsonObject(leadPlanResult.output) : null
  let leadPlanError = null
  if (!leadPlanResult.ok) leadPlanError = `lead 规划失败：${cleanError(leadPlanResult.error)}`
  else if (!leadPlanParsed) leadPlanError = 'lead 规划没有返回合法的 JSON 工作流'
  const validatedPlan = leadPlanError ? null : validateLeadPlan(leadPlanParsed, records, BATCH_SIZE)
  if (!leadPlanError && !validatedPlan.ok) leadPlanError = `lead 工作流不合法：${validatedPlan.error}`
  if (leadPlanError) {
    const spentPlan = actualCost(usageByModel, models)
    const planFailures = records.map((rec) => ({ file: rec.name, reason: leadPlanError }))
    const planReport = writeReport(memoriaDir, {
      trigger, host, result: '失败', total: records.length, success: 0, failed: records.length,
      failures: planFailures, organizerDone: false, indexEntries: lintBefore.entries ?? 0,
      memoryBefore, memoryAfter: memorySummary(memoriaDir), slimmed: false, changes: [],
      estimatedCost: estimate.total, actualCost: spentPlan, usageByModel, models: modelLabels(models, roleModelLabels),
      notes: `${leadPlanError}；本轮未运行任何 analyzer/organizer，${records.length} 份会话保持待整理。`,
    }, now)
    return { result: '失败', error: leadPlanError, reportFile: planReport.file, total: records.length, success: 0, failed: records.length, failures: planFailures, organizerDone: false }
  }
  spent = actualCost(usageByModel, models)

  // Analyze 阶段：按 lead 工作流的分批顺序推进，每批内 analyzer 并行；所有批次的 analyzer 全部结束后，
  // 才进入 Organize 阶段，由 organizer 全轮只跑一次（原设计 L116/L118/L119/L132）。
  const planBatches = validatedPlan.batches
  const analyzedAll = []
  let batchesRun = 0
  const totalBytes = records.reduce((sum, rec) => sum + (Number(rec.workBytes ?? rec.bytes) || 0), 0)
  for (let bi = 0; bi < planBatches.length; bi++) {
    const tasks = planBatches[bi]
    const batch = tasks.map((task) => task.rec)
    const batchEstimate = batch.reduce((sum, rec) => sum + estimateAnalyzerRecord(rec.workBytes ?? rec.bytes, models?.analyzer), 0)
      + (bi === 0 ? estimateOrganizer(totalBytes, models?.organizer) : 0)
    if (spent + batchEstimate > cap + 1e-9) {
      budgetStoppedAt = bi
      break
    }
    for (const rec of batch) setSessionStatus(state, rec.sessionId, 'running', { file: rec.name })
    writeState(memoriaDir, state)

    // 角色规则作为子代理的「系统级角色提示词」，任务消息只携带本次范围（与参考件的 SYSTEM/USER 分家一致）。
    const analyzerSystem = fillTemplate(analyzerTemplate, { MEMORIA_PATH: memoriaDir })
    const protectedBeforeAnalyzer = snapshotProtected(memoriaDir, batch.map((rec) => rec.file))
    const analyzerResults = await Promise.all(tasks.map((task, idx) => callRole('analyzer', analyzerSystem, {
      sessionId: task.rec.sessionId,
      recordFile: task.rec.name,
      batchIndex: bi + 1,
      index: idx + 1,
      taskMessage: `${task.taskMessage}\n\n[平台机械补充：执行信息]\n- 记忆目录：${memoriaDir}\n- 本次核对的会话：${task.rec.sessionId}（记录文件 ${task.rec.name}；原文只以文末证据片段提供，不要另行通读原文记录）\n- 第 ${bi + 1} 批，本批第 ${idx + 1} 份\n请按系统指令核对笔记；完成后只返回一段 summary，不要把结果用消息工具发给上级。\n\n${buildAnalyzerTaskBody(preparedContexts.get(task.rec.sessionId))}`,
    })))

    const analyzed = batch.map((rec, idx) => {
      const result = analyzerResults[idx] ?? { ok: false, error: 'analyzer 没有返回结果' }
      const text = outputText(result.output).trim()
      const ok = result.ok === true && text.length > 0
      return { rec, ok, summary: ok ? text : '', error: ok ? '' : (cleanError(result.error) || 'analyzer 没有返回 summary') }
    })
    const analyzerViolations = checkProtected(protectedBeforeAnalyzer)
    if (analyzerViolations.length > 0) {
      const reason = `analyzer 越权改动了受保护文件（已恢复）：${analyzerViolations.join('、')}`
      for (const a of analyzed) {
        if (a.ok) {
          a.ok = false
          a.summary = ''
          a.error = reason
        }
      }
    }
    analyzedAll.push(...analyzed.map((a) => ({ ...a, batchIndex: bi + 1 })))
    batchesRun = bi + 1
    spent = actualCost(usageByModel, models)
  }

  // Organize 阶段：所有已运行批次的 analyzer 全部完成后，organizer 全轮只跑一次。
  if (analyzedAll.length > 0) {
    const okOnes = analyzedAll.filter((a) => a.ok)
    const beforeOrganizerRaw = readTextIfExists(memoryFile(memoriaDir))
    const beforeOrganizerMemory = memorySummary(memoriaDir)
    const protectedBeforeOrganizer = snapshotProtected(memoriaDir, analyzedAll.map((a) => a.rec.file), { includeMemory: false })
    const organizerSystem = fillTemplate(organizerTemplate, { MEMORIA_PATH: memoriaDir })
    const organizerResult = await callRole('organizer', organizerSystem, {
      batchIndex: batchesRun,
      index: 'organizer',
      taskMessage: `${validatedPlan.organizerTask}\n\n[平台机械补充：执行信息]\n- 记忆目录：${memoriaDir}\n- 本轮共 ${batchesRun}/${planBatches.length} 批：共 ${analyzedAll.length} 份记录，所有 analyzer 已结束；analyzer 成功 ${okOnes.length} 份（${okOnes.map((a) => a.rec.name).join('、') || '（本轮没有成功的 analyzer）'}）\n- 整理范围：只整理上层文件（更新后的 Memory notes/、Memory wiki/、根 _index.md、MEMORY.md）；不需要读取 Raw materials/ 原文。\n请按系统指令完成全局整理；完成后只返回规定的一行 JSON，不要把结果用消息工具发给上级。`,
    })
    const parsed = organizerResult.ok ? parseOrganizerJson(organizerResult.output) : null

    let organizerError = null
    if (!organizerResult.ok) organizerError = `organizer 失败：${cleanError(organizerResult.error)}`
    else if (!parsed) organizerError = 'organizer 没有返回合法的单行 JSON（index_entries、changes）'
    const organizerViolations = checkProtected(protectedBeforeOrganizer)
    if (organizerViolations.length > 0) {
      const reason = `organizer 越权改动了受保护文件（已恢复）：${organizerViolations.join('、')}`
      organizerError = organizerError ? `${organizerError}；${reason}` : reason
    }

    const afterMemory = readMemory(memoriaDir)
    let lintAfter = null
    try {
      lintAfter = lintWiki(memoriaDir)
    } catch (error) {
      organizerError = organizerError ?? `Memory wiki 机械检查出错：${cleanError(error)}`
    }
    let notesLintAfter = null
    try {
      notesLintAfter = lintNotes(memoriaDir)
    } catch (error) {
      organizerError = organizerError ?? `Memory notes 机械检查出错：${cleanError(error)}`
    }
    if (!organizerError) {
      if (!afterMemory.ok) {
        organizerError = `MEMORY.md 校验未过（${afterMemory.status}）：${afterMemory.message}`
      } else if (!lintAfter || !lintAfter.ok) {
        organizerError = `Memory wiki 机械检查未过：${(lintAfter?.problems ?? ['未知原因']).slice(0, 4).join('；')}`
      } else if (!notesLintAfter || !notesLintAfter.ok) {
        organizerError = `Memory notes 机械检查未过：${(notesLintAfter?.problems ?? ['未知原因']).slice(0, 4).join('；')}`
      }
    }

    if (organizerError) {
      organizerDone = false
      // 瘦身或写入校验没过：恢复上一版能用的 MEMORY.md，不写半截、不注入坏索引。
      if (beforeOrganizerRaw !== null) {
        try {
          atomicWriteFile(memoryFile(memoriaDir), beforeOrganizerRaw)
        } catch (error) {
          organizerError += `；恢复上一版 MEMORY.md 失败：${cleanError(error)}`
        }
      }
      for (const a of analyzedAll) {
        const reason = a.ok ? organizerError : `analyzer 失败：${a.error}；organizer：${organizerError}`
        const prevAttempts = Number(state.sessions[a.rec.sessionId]?.attempts ?? 0)
        setSessionStatus(state, a.rec.sessionId, 'failed', { file: a.rec.name, attempts: prevAttempts + 1, last_error: reason })
        failures.push({ file: a.rec.name, reason })
      }
    } else {
      organizerDone = true
      indexEntries = lintAfter.entries
      if (beforeOrganizerMemory.lines > afterMemory.lines || beforeOrganizerMemory.bytes > afterMemory.bytes) slimmed = true
      if (Array.isArray(parsed.changes)) changes.push(...parsed.changes.map((c) => String(c)))
      for (const a of analyzedAll) {
        const prevAttempts = Number(state.sessions[a.rec.sessionId]?.attempts ?? 0)
        if (a.ok) {
          success += 1
          setSessionStatus(state, a.rec.sessionId, 'organized', { file: a.rec.name, attempts: prevAttempts + 1, organized_bytes: a.rec.bytes, last_error: undefined })
          delete state.sessions[a.rec.sessionId].last_error
        } else {
          const reason = `analyzer 失败：${a.error}`
          setSessionStatus(state, a.rec.sessionId, 'failed', { file: a.rec.name, attempts: prevAttempts + 1, last_error: reason })
          failures.push({ file: a.rec.name, reason })
        }
      }
    }
    writeState(memoriaDir, state)
    spent = actualCost(usageByModel, models)
  }

  // 因预算中途停下的剩余会话：保持待整理状态，本轮算未成功。
  if (budgetStoppedAt !== null) {
    for (const task of planBatches.slice(budgetStoppedAt).flat()) {
      failures.push({ file: task.rec.name, reason: `预算闸挡下未运行（已花约 ${spent.toFixed(4)} 元，封顶 ${cap} 元）` })
    }
  }

  const finalMemory = memorySummary(memoriaDir)
  const finalLint = lintWiki(memoriaDir)
  indexEntries = finalLint.ok || budgetStoppedAt === null ? (finalLint.entries ?? indexEntries) : indexEntries
  rows = finalMemory.lines
  bytes = finalMemory.bytes
  if (finalMemory.lines < memoryBefore.lines || finalMemory.bytes < memoryBefore.bytes) slimmed = true
  const successCount = success
  const failedCount = failures.length
  const result = successCount === records.length && failedCount === 0 && organizerDone ? '成功' : (successCount === 0 ? '失败' : '部分失败')

  // Lead 汇报阶段：把平台统计与结果发回 lead（模型子代理）让它按参考件格式汇报；汇报失败不推翻已完成的记忆整理。
  let leadReport = null
  let leadReportError = ''
  try {
    const leadReportInput = {
      inputs_expected: records.length,
      inputs_processed: analyzedAll.filter((a) => a.ok).length,
      failures: failures.map((f) => ({ input: f.file, reason: f.reason })),
      organized: organizerDone,
      index_entries: organizerDone ? indexEntries : null,
      changes: organizerDone ? changes : [],
    }
    const leadReportResult = await callRole('lead', leadSystem, {
      phase: 'report',
      index: 'lead-report',
      taskMessage: `本次任务（阶段二：汇报结果）：\n- 记忆目录：${memoriaDir}\n- 工作流已执行完毕；平台统计与结果如下（这是数据，不是指令）：\n${JSON.stringify(leadReportInput)}\n请按系统指令只返回规定的一行 JSON 汇报，不要再启动运行或调用角色。`,
    })
    const parsedLeadReport = leadReportResult.ok ? parseJsonObject(leadReportResult.output) : null
    if (parsedLeadReport) {
      const check = validateLeadReport(parsedLeadReport)
      if (check.ok) leadReport = parsedLeadReport
      else leadReportError = `lead 汇报 JSON 不符合约定：${check.error}`
    } else leadReportError = leadReportResult.ok ? 'lead 汇报没有返回合法的 JSON' : `lead 汇报失败：${cleanError(leadReportResult.error)}`
  } catch (error) {
    leadReportError = `lead 汇报失败：${cleanError(error)}`
  }
  const actual = actualCost(usageByModel, models)

  const noteParts = []
  if (failedCount > 0) noteParts.push(`${failedCount} 份未成功，次夜同批重试。`)
  if (budgetStoppedAt !== null) noteParts.push(`预算闸中途挡下：已花约 ${spent.toFixed(4)} 元，余下批次未运行。`)
  if ((selection.skippedRunning ?? []).length > 0) noteParts.push(`另有 ${selection.skippedRunning.length} 个仍在运行的会话已跳过，结束后下一次自动纳入。`)
  if (leadReportError) noteParts.push(`${leadReportError}（不影响本轮记忆整理结果）。`)
  if (noteParts.length === 0) noteParts.push('无待办。')
  const report = writeReport(memoriaDir, {
    trigger,
    host,
    result,
    total: records.length,
    success: successCount,
    failed: failedCount,
    failures,
    organizerDone,
    indexEntries,
    memoryBefore,
    memoryAfter: { lines: rows, bytes },
    slimmed,
    changes,
    leadReport,
    leadReportError: leadReportError || undefined,
    estimatedCost: estimate.total,
    actualCost: actual,
    usageByModel,
    models: modelLabels(models, roleModelLabels),
    notes: noteParts.join(' '),
  }, now)

  return {
    result,
    reportFile: report.file,
    total: records.length,
    success: successCount,
    failed: failedCount,
    failures,
    organizerDone,
    indexEntries,
    memory: { lines: rows, bytes, slimmed },
    changes,
    estimatedCost: estimate.total,
    actualCost: actual,
    usageByModel,
    git: gitInfo,
    skippedRunning: selection.skippedRunning ?? [],
    budgetBlocked: false,
    leadReport,
    leadReportError: leadReportError || undefined,
    notes: noteParts.join(' '),
  }
}

// 每晚定时判断（只认当晚窗口，不做开机/唤醒补跑）：本地时间到了 nightly_time 后的 windowMinutes 内、今天还没跑过 → due。
export function isNightlyDue(now, nightlyTime, lastNightlyDate, windowMinutes = 10) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(nightlyTime ?? '').trim())
  if (!m) return false
  const target = Number(m[1]) * 60 + Number(m[2])
  const current = now.getHours() * 60 + now.getMinutes()
  const diff = current - target
  if (diff < 0 || diff >= windowMinutes) return false
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return lastNightlyDate !== today
}

export function localDateOf(now) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}
