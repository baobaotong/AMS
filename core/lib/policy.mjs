// AMS 共享核心：读写权限纯策略（宿主无关，不依赖 DSH）。
// 口径（v0.4 §4.6 / §5，主人确认 2026-12-30）：
//   - 普通会话：只能写 Memory notes/**；wiki/_index.md/MEMORY.md/Dreaming/配置/原文只读。
//   - Dreaming analyzer：Memory notes/**、Memory wiki/**（含根 _index.md）；不能写 MEMORY.md、原文、配置。
//   - Dreaming organizer：Memory notes/**、Memory wiki/**（含根 _index.md）、MEMORY.md；仍不能写原文/配置。
//   - 知识 wiki 建库角色（仅用户主动发起）：只写 Memory wiki/<库名>/**；organizer 另可写根 Memory wiki/_index.md；
//     库内 schema.md 建库期间只读；不能写其他知识库/经验 wiki 页/notes/MEMORY.md/原文/Dreaming/配置。
// 本文件只回答「某个角色的文件写入目标是否允许」，不调用任何宿主 API；DSH 的 tools.guard / restrict 在适配器层。
import { isAbsolute, relative, resolve } from 'node:path'

export const POLICY_ROLES = [
  'session',
  'dreaming-lead',
  'dreaming-analyzer',
  'dreaming-organizer',
  'knowledge-extractor',
  'knowledge-resolver',
  'knowledge-analyzer',
  'knowledge-organizer',
]

export const LIBRARY_NAME_RE = /^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff._-]*$/

export function isValidLibraryName(library) {
  const name = String(library ?? '').trim()
  return Boolean(name) && LIBRARY_NAME_RE.test(name) && !name.includes('..') && !name.includes('/') && !name.includes('\\')
}

// 与 DSH tools.restrict 口径一致：受限角色（Dreaming / 知识 wiki 角色）禁用 shell 与代码执行类工具。
export const SHELL_CODE_TOOL_DENY = ['pwsh', 'bash', 'shell', 'run_code', 'cua_run_code', 'execute_command', 'terminal', 'node_python']
// lead 是模型子代理，但原设计要求它不读会话记录、不改记忆：文件读写/搜索、shell/代码、再委派、
// 记忆写入工具与 dreaming 入口都不给它，只让它输出规划/汇报 JSON。
export const LEAD_DENY_TOOLS = [
  ...SHELL_CODE_TOOL_DENY,
  'read', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'read_image', 'ams_write',
  'dreaming', 'subagent', 'subagent_fork', 'send_message', 'list_agents', 'file_placement',
]

function inside(root, target) {
  const rel = relative(root, target)
  if (rel === '') return { inside: true, rel: '' }
  if (rel.startsWith('..') || isAbsolute(rel)) return { inside: false, rel }
  return { inside: true, rel }
}

function toPosix(p) {
  return p.replaceAll('\\', '/')
}

function caseFold(p, insensitive) {
  return insensitive ? p.toLowerCase() : p
}

export function createWritePolicy({ memoriaDir, role = 'session', library = null } = {}) {
  if (!memoriaDir) throw new Error('createWritePolicy 缺少 memoriaDir')
  if (!POLICY_ROLES.includes(role)) throw new Error(`未知权限角色：${role}`)
  const root = resolve(memoriaDir)
  const insensitive = process.platform === 'win32'
  const knownRoot = caseFold(root, insensitive)
  const exactFiles = new Set()
  const dirs = []
  let readOnlySchema = false
  const addDir = (rel) => dirs.push(caseFold(toPosix(rel).replace(/\/+$/, ''), insensitive))
  const addFile = (rel) => exactFiles.add(caseFold(toPosix(rel).replace(/^\/+/, ''), insensitive))

  if (role === 'session') {
    addDir('Memory notes')
  } else if (role === 'dreaming-lead') {
    // lead 不写任何文件（工作流由平台执行）
  } else if (role === 'dreaming-analyzer') {
    addDir('Memory notes')
    addDir('Memory wiki')
  } else if (role === 'dreaming-organizer') {
    addDir('Memory notes')
    addDir('Memory wiki')
    addFile('MEMORY.md')
  } else {
    if (!isValidLibraryName(library)) throw new Error(`知识 wiki 建库角色缺少合法库名：${JSON.stringify(library)}`)
    const lib = String(library).trim()
    addDir(`Memory wiki/${lib}`)
    readOnlySchema = true
    if (role === 'knowledge-organizer') addFile('Memory wiki/_index.md')
  }

  function checkPath(targetPath) {
    if (typeof targetPath !== 'string' || targetPath.trim() === '' || targetPath.includes('\0')) {
      return { allowed: false, reason: '写入目标路径不合法（为空或含空字节）' }
    }
    const abs = isAbsolute(targetPath) ? resolve(targetPath) : resolve(root, targetPath)
    const foldedAbs = caseFold(abs, insensitive)
    const contained = inside(knownRoot, foldedAbs)
    if (!contained.inside) {
      // 记忆守门只管记忆实例内的路径：普通会话照常写工作区/项目文件（交给宿主沙箱与其它规则）；
      // 受限角色（Dreaming / 知识 wiki 建库角色）只做记忆工作，拒绝写实例外任何路径。
      if (role === 'session') return { allowed: true, reason: '', outsideInstance: true }
      return { allowed: false, reason: `受限角色 ${role} 只允许写记忆实例内的记忆文件，拒绝实例外路径：${targetPath}` }
    }
    const rel = contained.rel.replaceAll('\\', '/')
    if (rel === '') return { allowed: false, reason: `拒绝把记忆实例目录本身当作文件写入：${targetPath}` }
    if (readOnlySchema && rel.toLowerCase() === `memory wiki/${String(library).trim().toLowerCase()}/schema.md`) {
      return { allowed: false, reason: '建库期间 schema.md 只读，任何角色不得改写' }
    }
    if (exactFiles.has(rel)) return { allowed: true, reason: '' }
    for (const dir of dirs) {
      if (rel === dir || rel.startsWith(`${dir}/`)) return { allowed: true, reason: '' }
    }
    return { allowed: false, reason: `角色 ${role} 无权写该路径：${rel || targetPath}` }
  }

  function isAllowed(targetPath) {
    return checkPath(targetPath).allowed
  }

  return {
    role,
    library: library ? String(library).trim() : null,
    memoriaDir: root,
    checkPath,
    isAllowed,
    writableDirs: dirs.map((d) => d),
    writableFiles: [...exactFiles],
  }
}

// 从会话文本里找知识 wiki 建库角色的机械标记（由 lead 在子代理任务提示词里写明）：
//   AMS角色：extractor；知识库：<库名>
// 返回 { role: 'knowledge-extractor', library } 或 null。
export function parseKnowledgeRoleMarker(text) {
  if (typeof text !== 'string' || !text) return null
  const m = /AMS\s*角色\s*[：:]\s*(extractor|resolver|analyzer|organizer)\s*[;；,，\s]\s*知识库\s*[：:]\s*([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff._-]*)/.exec(text)
  if (!m) return null
  const library = m[2].trim()
  if (!isValidLibraryName(library)) return null
  return { role: `knowledge-${m[1]}`, library }
}
