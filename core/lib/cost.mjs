// AMS 共享核心：Dreaming 预算预估与实际费用估算（按宿主配置 models 里的单价；没配用保守默认价）。
export const DEFAULT_PRICE_CNY_PER_MILLION = Object.freeze({ input: 4, output: 16, cache_read: 0 })

function num(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

export function normalizePrice(spec) {
  const pricing = spec && typeof spec === 'object' && spec.pricing && typeof spec.pricing === 'object' ? spec.pricing : {}
  return {
    input: num(pricing.input_cny_per_million, DEFAULT_PRICE_CNY_PER_MILLION.input),
    output: num(pricing.output_cny_per_million, DEFAULT_PRICE_CNY_PER_MILLION.output),
    cache_read: num(pricing.cache_read_cny_per_million, DEFAULT_PRICE_CNY_PER_MILLION.cache_read),
  }
}

export function modelLabel(spec, role = 'model') {
  if (spec && typeof spec === 'object' && typeof spec.provider === 'string' && typeof spec.model === 'string' && spec.provider && spec.model) {
    return `${spec.provider}/${spec.model}`
  }
  if (spec && typeof spec === 'object' && typeof spec.model === 'string' && spec.model) return spec.model
  return `${role}（继承主理会话当前模型）`
}

export function tokensToCost(usage, price) {
  const input = num(usage?.inputTokens, 0)
  const output = num(usage?.outputTokens, 0)
  const cacheRead = num(usage?.cacheReadTokens, 0)
  return (input * price.input + output * price.output + cacheRead * price.cache_read) / 1_000_000
}

// 保守预估：输入大小是「本次整理实际要读的上下文」——2026-12-31 流程优化后为
// 「本场笔记正文 + 机械检索命中的原文证据片段」字节数（record.workBytes；不要求通读整份原文）；
// 旧调用只给 record.bytes 时按 bytes 估（兼容）。
// 除上下文字节外还要覆盖子代理的系统提示词/角色规则/工具定义与最少往返开销：
// 2026-12-30 R-2 真实小样本（2 份约 1KB 虚构会话、5 次子代理）实测：输入 125131 + 缓存读 1096832、输出 21207 tokens，
// 按默认保守价约 0.84 元；旧公式只估 0.22 元（约 1/4）。以下固定开销按实测上调，留约 10%+ 余量，避免预算闸系统性低估。
export function estimateAnalyzerRecord(bytes, spec) {
  const price = normalizePrice(spec)
  const safeBytes = Math.max(0, Number(bytes) || 0)
  return tokensToCost({
    inputTokens: Math.ceil(safeBytes / 4) + 40000,
    outputTokens: Math.max(6000, Math.ceil(safeBytes / 16)),
  }, price)
}

export function estimateOrganizer(batchBytes, spec) {
  const price = normalizePrice(spec)
  const safeBytes = Math.max(0, Number(batchBytes) || 0)
  return tokensToCost({
    inputTokens: 40000 + Math.ceil(safeBytes / 32),
    outputTokens: 9000,
  }, price)
}

// lead 是模型子代理（阶段一规划工作流 + 阶段二汇报结果两次调用）；按记录数估一个保守固定开销。
export function estimateLead(recordCount, spec) {
  const price = normalizePrice(spec)
  const n = Math.max(0, Number(recordCount) || 0)
  return tokensToCost({ inputTokens: 16000 + n * 200, outputTokens: 4000 }, price)
}

export function estimateRun({ records, models = {}, batchSize = 20 }) {
  let analyzerTotal = 0
  const batches = []
  for (let i = 0; i < records.length; i += batchSize) {
    const chunk = records.slice(i, i + batchSize)
    const analyzer = chunk.reduce((sum, record) => sum + estimateAnalyzerRecord(record.workBytes ?? record.bytes, models?.analyzer), 0)
    analyzerTotal += analyzer
    batches.push({ analyzer, organizer: 0, total: analyzer })
  }
  const allBytes = records.reduce((sum, record) => sum + (Number(record.workBytes ?? record.bytes) || 0), 0)
  const organizer = estimateOrganizer(allBytes, models?.organizer)
  const lead = estimateLead(records.length, models?.lead)
  if (batches.length > 0) {
    batches[0].organizer = organizer
    batches[0].total += organizer
  }
  return { total: analyzerTotal + organizer + lead, batches, organizer, lead }
}

export function sumUsage(list) {
  const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
  for (const usage of list ?? []) {
    if (!usage) continue
    total.inputTokens += num(usage.inputTokens, 0)
    total.outputTokens += num(usage.outputTokens, 0)
    total.cacheReadTokens += num(usage.cacheReadTokens, 0)
    total.cacheWriteTokens += num(usage.cacheWriteTokens, 0)
    total.reasoningTokens += num(usage.reasoningTokens, 0)
  }
  return total
}

// usageByModel 形如 { 'provider/model': {inputTokens,...} }；单价优先找 models 下同标签的角色配置，否则用默认价。
export function actualCost(usageByModel, models = {}) {
  let total = 0
  for (const [label, usage] of Object.entries(usageByModel ?? {})) {
    const roleSpec = Object.values(models ?? {}).find((spec) => spec && typeof spec === 'object' && modelLabel(spec) === label)
    total += tokensToCost(usage, normalizePrice(roleSpec))
  }
  return total
}
