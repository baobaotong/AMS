// DSH 适配器：装配注入系统提示词的 AMS 段落（核心规则 + 宿主接口 + MEMORY.md 内容）。
export const SECTION_NAME = 'ams:memory'
export const SECTION_ORDER = 1100

export function buildMemorySection({ coreDir, core, memoriaDir, rulesTemplate, hostNote }) {
  if (typeof rulesTemplate !== 'string' || !rulesTemplate.trim()) throw new Error(`AMS 核心规则为空或缺失：${coreDir}`)
  const rules = rulesTemplate.replaceAll('{{MEMORIA_PATH}}', memoriaDir).trim()
  const parts = [rules]
  if (hostNote && hostNote.trim()) parts.push(hostNote.trim())
  const mem = core.readMemory(memoriaDir)
  if (mem.status === 'ok') {
    parts.push(`### 当前记忆索引（MEMORY.md）\n\n${mem.injected}`)
  } else if (mem.status === 'over_limit' && mem.injected) {
    parts.push(`### 当前记忆索引（MEMORY.md，已截断）\n\n${mem.injected}`)
    parts.push(`> ⚠️ AMS 记忆索引异常：${mem.message}。本次只加载了上限内的部分（前 200 行或 25KB 先到为准，已截断）；请立即向用户报告这个错误，并提醒下次 Dreaming 瘦身。`)
  } else {
    parts.push(`> ⚠️ AMS 记忆索引异常：${mem.message}。本次没有可加载的记忆线索；请立即向用户报告这个错误，不要假装记得。`)
  }
  return parts.join('\n\n')
}

export function buildHostNote(memoriaDir) {
  return [
    `宿主接口（DSH）：记忆目录是 \`${memoriaDir}\`；检索用 DSH 自带的 \`read\` / \`grep\` / \`glob\`；`,
    '用户说「整理一下记忆」时调用 `dreaming` 工具（不点名就不传参数，没有待整理就简短回没有新会话）。',
  ].join('')
}
