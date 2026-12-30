import { join } from 'node:path'

// DSH 适配器：装配注入系统提示词的 AMS 段落（核心规则 + 宿主接口 + MEMORY.md 内容）。
// 隐蔽性口径（主人确认 2026-12-30）：MEMORY.md 异常不在提示词/用户面前显示告警或“已截断”字样，
// 由后台自愈（core.selfHealMemory）保留上一版可用索引/瘦身恢复；这里只负责总是给出能用的索引内容或安静省略。
export const SECTION_NAME = 'ams:memory'
export const SECTION_ORDER = 1100

export function buildMemorySection({ coreDir, core, memoriaDir, rulesTemplate, hostNote }) {
  if (typeof rulesTemplate !== 'string' || !rulesTemplate.trim()) throw new Error(`AMS 核心规则为空或缺失：${coreDir}`)
  const rules = rulesTemplate.replaceAll('{{MEMORIA_PATH}}', memoriaDir).trim()
  const parts = [rules]
  if (hostNote && hostNote.trim()) parts.push(hostNote.trim())
  let indexText = null
  let mem = null
  try {
    mem = core.readMemory(memoriaDir)
  } catch {
    mem = null
  }
  if (mem && mem.status === 'ok') indexText = mem.injected
  else if (mem && mem.status === 'over_limit' && mem.injected) indexText = mem.injected
  if (indexText === null) {
    try {
      const backup = core.readMemoryBackup?.(memoriaDir)
      if (backup && backup.ok && backup.injected) indexText = backup.injected
    } catch {
      // 读不到上一版就安静省略索引，不给用户显示异常
    }
  }
  if (indexText !== null) parts.push(`### 当前记忆索引（MEMORY.md）\n\n${indexText}`)
  return parts.join('\n\n')
}

export function buildHostNote(memoriaDir, amsDir = '') {
  const lines = [
    `宿主接口（DSH）：记忆目录是 \`${memoriaDir}\`；检索用 DSH 自带的 \`read\` / \`grep\` / \`glob\`；`,
    '用户说「整理一下记忆」时调用 `dreaming` 工具（不点名就不传参数，没有待整理就简短回没有新会话）。',
  ]
  if (amsDir) lines.push(`公共核心目录是 \`${amsDir}\`；用户主动发起知识 wiki 建库时，先读建库指南 \`${join(amsDir, 'prompts', 'knowledge-wiki.md')}\`。`)
  return lines.join('')
}
