// AMS 共享核心：Memory wiki / Memory notes 的确定性机械检查（薄包装）。
// 正本检查逻辑在 core/bin/wiki_checks.py（确定性 Python：wiki_lint、sweep_stubs、lint_notes）；
// 本文件只负责调用 Python、解析 JSON，避免 Node 与 Python 两套规则漂移。
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const NON_PAGES = new Set(['_index.md', '检索手册.md', 'schema.md'])
export const WIKI_PAGE_MAX_BYTES = 100 * 1024
export const NOTE_STUB_RE = /^MOVED TO Memory notes\/([^\r\n]+\.md)$/

// 兼容导出的纯工具（测试与调用方使用；机械检查本身只在 Python 正本里跑）。
export function parseFrontmatter(text) {
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text)
  if (!m) return { data: null, body: text, duplicates: [], blocks: 0 }
  const data = {}
  const duplicates = []
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
    if (!kv) continue
    if (Object.prototype.hasOwnProperty.call(data, kv[1])) duplicates.push(kv[1])
    let value = kv[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    data[kv[1]] = value
  }
  const rest = text.slice(m[0].length)
  const extraBlock = /^\s*---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/.test(rest) ? 1 : 0
  return { data, body: rest, duplicates, blocks: 1 + extraBlock }
}

export function isStubText(text) {
  return /^MOVED TO \[\[[^\]\r\n]+\]\]\s*$/.test(text.trim())
}

export function linkTargets(text) {
  const targets = []
  const re = /\[\[([^\[\]|#\r\n]+)(?:[|#][^\[\]\r\n]*)?\]\]/g
  let m
  while ((m = re.exec(text)) !== null) targets.push(m[1].trim())
  return targets
}

export function wikiRoot(memoriaDir) {
  return join(memoriaDir, 'Memory wiki')
}

export function notesRoot(memoriaDir) {
  return join(memoriaDir, 'Memory notes')
}

export function isNoteStubText(text) {
  return NOTE_STUB_RE.test(text.trim())
}

export function checksScriptPath() {
  const here = dirname(fileURLToPath(import.meta.url))
  // 仓库/安装位布局：lib/wiki.mjs 的 ../bin/wiki_checks.py；
  // 适配器 loadCore 版本化缓存布局：缓存目录下直接平铺 lib 文件 + bin/wiki_checks.py。
  const flat = join(here, 'bin', 'wiki_checks.py')
  if (existsSync(flat)) return flat
  return join(here, '..', 'bin', 'wiki_checks.py')
}

function pythonCandidates() {
  const list = []
  if (process.env.AMS_PYTHON && process.env.AMS_PYTHON.trim()) list.push([process.env.AMS_PYTHON.trim()])
  if (process.platform === 'win32') {
    const home = process.env.USERPROFILE || homedir()
    const local = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    for (const version of ['Python312', 'Python313', 'Python311', 'Python310']) {
      for (const base of [join(local, 'Programs', 'Python', version, 'python.exe'), join(home, 'AppData', 'Local', 'Programs', 'Python', version, 'python.exe')]) {
        if (existsSync(base)) list.push([base])
      }
    }
  }
  list.push(['python'], ['python3'], ['py', '-3'])
  return list
}

let resolvedPython = undefined

export function resolvePython() {
  if (resolvedPython !== undefined) return resolvedPython
  for (const candidate of pythonCandidates()) {
    try {
      const probe = spawnSync(candidate[0], [...candidate.slice(1), '--version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
      if (probe.error || probe.status !== 0) continue
      if (/Python\s+3\./i.test(`${probe.stdout ?? ''}${probe.stderr ?? ''}`)) {
        resolvedPython = candidate
        return resolvedPython
      }
    } catch {
      // 试下一个候选
    }
  }
  resolvedPython = null
  return resolvedPython
}

export function runPythonChecks(command, memoriaDir, extraArgs = []) {
  const script = checksScriptPath()
  if (!existsSync(script)) throw new Error(`确定性检查脚本缺失：${script}`)
  const python = resolvePython()
  if (!python) {
    throw new Error('找不到可用的 Python 3 解释器（确定性机械检查需要 Python；请安装 Python 3 并加入 PATH，或设置 AMS_PYTHON）')
  }
  const args = [...python.slice(1), script, command, memoriaDir, ...extraArgs, '--json']
  const result = spawnSync(python[0], args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  })
  if (result.error) throw new Error(`调用 Python 确定性检查失败：${result.error.message ?? result.error}`)
  let parsed
  try {
    parsed = JSON.parse(String(result.stdout ?? '').trim())
  } catch {
    const detail = String(result.stderr ?? '').trim() || `退出码 ${result.status}`
    throw new Error(`Python 确定性检查输出无法解析（${command}）：${detail}`)
  }
  if (parsed && parsed.ok === false && typeof parsed.error === 'string' && !Array.isArray(parsed.problems)) {
    throw new Error(parsed.error)
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`Python 确定性检查异常退出（${command}，退出码 ${result.status}）：${String(result.stderr ?? '').trim()}`)
  }
  return parsed
}

export function listWikiPages(memoriaDir) {
  // 兼容旧导出：只保留页面清单的轻量视图，机械判断一律走 lintWiki。
  const root = wikiRoot(memoriaDir)
  const result = lintWiki(memoriaDir)
  return { root, pages: result.activeSlugs.concat(result.stubSlugs), indexFile: join(root, '_index.md'), extraIndexes: [], errors: [], allMarkdown: [] }
}

export function lintWiki(memoriaDir) {
  return runPythonChecks('wiki_lint', memoriaDir)
}

// 知识 wiki 收尾用：先清掉只剩一行 MOVED TO 的存根（链接应已改指新 slug）。
// scope：可选，只清理 Memory wiki/<scope> 下的存根（知识 wiki 建库只动自己的库，不清理其他库/经验 wiki）。
export function sweepStubs(memoriaDir, { scope = '' } = {}) {
  const extra = scope ? ['--scope', String(scope)] : []
  const result = runPythonChecks('sweep_stubs', memoriaDir, extra)
  return result.removed ?? []
}

// Memory notes 的确定性结构检查（Python 正本）：NOTES.md 存在且非空、禁止子索引、退役存根格式与目标合法；
// 并返回每篇笔记的来源会话标注（供 Dreaming 自动选材：主会话与子会话同规则，只收被笔记标注的会话）。
export function lintNotes(memoriaDir) {
  return runPythonChecks('lint_notes', memoriaDir)
}
