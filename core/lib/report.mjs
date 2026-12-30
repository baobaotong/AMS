// AMS 共享核心：Dreaming 运行报告（中文 Markdown，主理适配器按已有结果机械写，不调模型）。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile, ensureDir } from './fsutil.mjs'
import { modelLabel } from './cost.mjs'

function pad(n) {
  return String(n).padStart(2, '0')
}

export function localDate(now) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function localDateTimeCompact(now) {
  return `${localDate(now)}_${pad(now.getHours())}${pad(now.getMinutes())}`
}

function clean(value, max = 300) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function renderReport(data) {
  const triggerLabel = data.trigger === 'nightly' ? '每晚自动（nightly）' : '手动（manual）'
  const lines = []
  lines.push('# AMS Dreaming 运行报告', '')
  lines.push(`- 触发：${triggerLabel}`)
  lines.push(`- 主理宿主：${clean(data.host || 'dsh', 40)}`)
  lines.push(`- 结果：${clean(data.result, 20)}`)
  lines.push(`- 待整理：${data.total ?? 0} 份；成功：${data.success ?? 0} 份；失败：${data.failed ?? 0} 份`)
  const failures = Array.isArray(data.failures) ? data.failures : []
  if (failures.length === 0) {
    lines.push('- 失败明细：无')
  } else {
    lines.push('- 失败明细：')
    for (const f of failures) {
      const retry = f.retry === false ? '' : '（次夜同批重试）'
      lines.push(`  - ${clean(f.file, 160)} — ${clean(f.reason, 300)}${retry}`)
    }
  }
  lines.push(`- organizer 完成：${data.organizerDone ? '是' : '否'}`)
  lines.push(`- \`_index.md\` 条目数：${data.indexEntries ?? 0}`)
  const mb = data.memoryBefore ?? { lines: 0, bytes: 0 }
  const ma = data.memoryAfter ?? { lines: 0, bytes: 0 }
  lines.push(`- \`MEMORY.md\`：${ma.lines} 行 / ${ma.bytes} 字节（整理前 ${mb.lines} 行 / ${mb.bytes} 字节）；本轮触发瘦身：${data.slimmed ? '是' : '否'}`)
  const changes = Array.isArray(data.changes) ? data.changes : []
  if (changes.length === 0) {
    lines.push('- changes 摘要：无')
  } else {
    lines.push('- changes 摘要：')
    const shown = changes.slice(0, 50)
    for (const change of shown) lines.push(`  - ${clean(change, 220)}`)
    if (changes.length > shown.length) lines.push(`  - …等共 ${changes.length} 条`)
  }
  lines.push(`- 费用：预估 ${Number(data.estimatedCost ?? 0).toFixed(4)} 元 / 实际约 ${Number(data.actualCost ?? 0).toFixed(4)} 元（估算）`)
  const usageByModel = data.usageByModel && typeof data.usageByModel === 'object' ? data.usageByModel : {}
  const usageEntries = Object.entries(usageByModel)
  if (usageEntries.length === 0) {
    lines.push('- 各模型 token 用量：无记录')
  } else {
    lines.push('- 各模型 token 用量：')
    for (const [label, u] of usageEntries) {
      lines.push(`  - \`${clean(label, 120)}\`：输入 ${u.inputTokens ?? 0}、输出 ${u.outputTokens ?? 0}、缓存读 ${u.cacheReadTokens ?? 0}、缓存写 ${u.cacheWriteTokens ?? 0}`)
    }
  }
  const models = data.models && typeof data.models === 'object' ? data.models : {}
  if (Object.keys(models).length > 0) {
    lines.push(`- 本轮所用模型：analyzer=${clean(models.analyzer ?? '', 120)}；organizer=${clean(models.organizer ?? '', 120)}；lead=${clean(models.lead ?? '', 120)}`)
  }
  const leadReport = data.leadReport && typeof data.leadReport === 'object' && !Array.isArray(data.leadReport) ? data.leadReport : null
  if (leadReport) {
    lines.push(`- lead 汇报：期望 ${Number(leadReport.inputs_expected) || 0} 份，处理 ${Number(leadReport.inputs_processed) || 0} 份，失败 ${Array.isArray(leadReport.failures) ? leadReport.failures.length : 0} 份；organizer 完成：${leadReport.organized ? '是' : '否'}；_index.md 条目数：${leadReport.index_entries ?? '未知'}；changes ${Array.isArray(leadReport.changes) ? leadReport.changes.length : 0} 条`)
  } else if (data.leadReportError) {
    lines.push(`- lead 汇报：未完成（${clean(data.leadReportError, 200)}）`)
  }
  lines.push(`- 后续：${clean(data.notes || '无待办。', 500)}`)
  lines.push('')
  return lines.join('\n')
}

export function writeReport(memoriaDir, data, now = new Date()) {
  const dir = join(memoriaDir, 'Dreaming', 'reports')
  ensureDir(dir)
  const base = `${localDateTimeCompact(now)}-${data.trigger === 'nightly' ? 'nightly' : 'manual'}`
  let file = join(dir, `${base}.md`)
  let n = 1
  while (existsSync(file)) {
    n += 1
    file = join(dir, `${base}-${n}.md`)
  }
  const text = renderReport(data)
  atomicWriteFile(file, text)
  return { file, text }
}

// 报告里的「本轮所用模型」：优先用真实运行观测到的模型（result.model / 用量标签），
// 没观测到才退回配置标签/「继承主理会话当前模型」。配置留空时不再把观测到的真实模型盖成占位文字。
export function modelLabels(models = {}, observed = {}) {
  const pick = (role) => {
    const seen = typeof observed?.[role] === 'string' ? observed[role].trim() : ''
    return seen || modelLabel(models?.[role], role)
  }
  return {
    analyzer: pick('analyzer'),
    organizer: pick('organizer'),
    lead: pick('lead'),
  }
}
