// AMS 共享核心：Memory wiki 的确定性机械检查（不靠提示词）：frontmatter、根 _index.md 完整准确、死链、存根。
import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { basename, join, relative, resolve as resolvePath, sep } from 'node:path'

const NON_PAGES = new Set(['_index.md', '检索手册.md', 'schema.md'])
export const WIKI_PAGE_MAX_BYTES = 100 * 1024
export const NOTE_STUB_RE = /^MOVED TO Memory notes\/([^\r\n]+\.md)$/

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

export function listWikiPages(memoriaDir) {
  const root = wikiRoot(memoriaDir)
  const pages = []
  const extraIndexes = []
  const errors = []
  const allMarkdown = []
  if (!existsSync(root)) return { root, pages, indexFile: join(root, '_index.md'), extraIndexes, errors, allMarkdown }
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      let content
      try {
        content = readFileSync(full, 'utf8')
      } catch {
        errors.push(`页面不可读：${relative(root, full).replaceAll('\\', '/')}`)
        continue
      }
      const rel = relative(root, full).replaceAll('\\', '/')
      allMarkdown.push({ rel, content })
      if (entry.name === '_index.md' && full !== join(root, '_index.md')) {
        extraIndexes.push(rel)
      }
      if (NON_PAGES.has(entry.name)) continue
      pages.push({
        file: full,
        rel,
        slug: basename(entry.name, '.md'),
        content,
        stub: isStubText(content),
      })
    }
  }
  walk(root)
  return { root, pages, indexFile: join(root, '_index.md'), extraIndexes, errors, allMarkdown }
}

export function lintWiki(memoriaDir) {
  const { root, pages, indexFile, extraIndexes, errors, allMarkdown } = listWikiPages(memoriaDir)
  const problems = []
  for (const error of errors) problems.push(error)
  for (const rel of extraIndexes) problems.push(`禁止子目录 _index.md：${rel}`)
  for (const item of allMarkdown) {
    if (Buffer.byteLength(item.content, 'utf8') > WIKI_PAGE_MAX_BYTES) {
      const already = pages.some((p) => p.rel === item.rel)
      if (!already) problems.push(`文件超过 100KB：${item.rel}`)
    }
  }
  const active = new Map()
  const stubs = new Map()
  for (const page of pages) {
    if (page.stub) {
      const target = /MOVED TO \[\[([^\]\r\n]+)\]\]/.exec(page.content.trim())?.[1]?.trim() ?? ''
      stubs.set(page.slug, target)
      continue
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(page.slug)) {
      problems.push(`slug 不合法（须小写字母/数字连字符）：${page.rel}`)
    }
    if (active.has(page.slug)) {
      problems.push(`重复 slug：[[${page.slug}]]（${active.get(page.slug).rel} 与 ${page.rel}）`)
      continue
    }
    if (Buffer.byteLength(page.content, 'utf8') > WIKI_PAGE_MAX_BYTES) {
      problems.push(`文件超过 100KB：${page.rel}`)
    }
    active.set(page.slug, page)
  }
  for (const [slug, target] of stubs) {
    if (!active.has(target)) problems.push(`退役存根指向不存在或仍是存根的页：${slug} → [[${target}]]`)
    if (active.has(slug)) problems.push(`slug 冲突：${slug} 同时是活页与存根`)
  }
  let indexText = null
  try {
    indexText = readFileSync(indexFile, 'utf8')
  } catch {
    problems.push('缺少根 `Memory wiki/_index.md`')
  }
  const entryOrder = []
  const entrySet = new Set()
  if (indexText !== null) {
    const occurrence = new Map()
    for (const line of indexText.split(/\r?\n/)) {
      const targets = linkTargets(line)
      if (targets.length > 1) problems.push(`_index.md 每个条目应独占一行：${line.trim().slice(0, 120)}`)
      for (const target of targets) {
        occurrence.set(target, (occurrence.get(target) ?? 0) + 1)
        if (!entrySet.has(target)) {
          entrySet.add(target)
          entryOrder.push(target)
        }
      }
    }
    for (const [target, count] of occurrence) {
      if (count > 1) problems.push(`_index.md 出现重复条目：[[${target}]]`)
    }
    if (active.size > 0 && !/^##\s+\S/m.test(indexText)) {
      problems.push('_index.md 缺少按领域分组（## <领域>）')
    }
    for (const slug of entryOrder) {
      if (!active.has(slug)) problems.push(`_index.md 条目指向不存在或已退役的页：[[${slug}]]`)
    }
    for (const slug of active.keys()) {
      if (!entrySet.has(slug)) problems.push(`活跃页没有 _index.md 条目：[[${slug}]]`)
    }
  }
  for (const page of active.values()) {
    const { data, body, duplicates, blocks } = parseFrontmatter(page.content)
    if (!data) {
      problems.push(`缺少 frontmatter：${page.rel}`)
    } else {
      if (blocks > 1) problems.push(`重复 frontmatter 块：${page.rel}`)
      for (const key of duplicates) problems.push(`frontmatter 字段重复（${key}）：${page.rel}`)
      if (!data.name) problems.push(`frontmatter 缺 name：${page.rel}`)
      else if (data.name !== page.slug) problems.push(`frontmatter name（${data.name}）与文件名 slug（${page.slug}）不一致：${page.rel}`)
      if (!data.description) problems.push(`frontmatter 缺 description：${page.rel}`)
    }
    for (const target of linkTargets(body)) {
      if (target === page.slug) continue
      if (!active.has(target) && !stubs.has(target)) problems.push(`死链：[[${target}]]（${page.rel}）`)
    }
  }
  return {
    ok: problems.length === 0,
    entries: entrySet.size,
    entryOrder,
    problems,
    activeSlugs: [...active.keys()].sort(),
    stubSlugs: [...stubs.keys()].sort(),
    root,
  }
}

// 知识 wiki 收尾用：先清掉只剩一行 MOVED TO 的存根（链接应已改指新 slug）。
// scope：可选，只清理 Memory wiki/<scope> 下的存根（知识 wiki 建库只动自己的库，不清理其他库/经验 wiki）。
export function sweepStubs(memoriaDir, { scope = '' } = {}) {
  const { root, pages } = listWikiPages(memoriaDir)
  const removed = []
  const failed = []
  let scopeRel = ''
  if (scope) {
    const abs = resolvePath(root, scope)
    const rootAbs = resolvePath(root)
    if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) throw new Error(`sweepStubs scope 越界：${scope}`)
    scopeRel = relative(root, abs).replaceAll('\\', '/')
  }
  for (const page of pages) {
    if (!page.stub) continue
    if (scopeRel && !(page.rel === scopeRel || page.rel.startsWith(`${scopeRel}/`))) continue
    try {
      // 删除前再次确认仍是存根。
      if (!isStubText(readFileSync(page.file, 'utf8'))) continue
      unlinkSync(page.file)
      removed.push(page.rel)
    } catch (error) {
      failed.push(`${page.rel}（${error?.message ?? error}）`)
    }
  }
  if (failed.length > 0) {
    const done = removed.length > 0 ? `；已清掉：${removed.join('、')}` : ''
    throw new Error(`清除存根失败：${failed.join('、')}${done}`)
  }
  return removed
}

// Memory notes 的确定性结构检查（不靠提示词）：NOTES.md 存在且非空、禁止子索引、退役存根只能是一行
// `MOVED TO Memory notes/<相对路径>` 且目标存在且不是存根。笔记不设大小上限，不强制 frontmatter。
export function lintNotes(memoriaDir) {
  const root = notesRoot(memoriaDir)
  const problems = []
  const files = []
  const stubs = []
  const notesFile = join(root, 'NOTES.md')
  let outer = ''
  try {
    outer = readFileSync(notesFile, 'utf8')
  } catch {
    problems.push('Memory notes/NOTES.md 缺失或不可读')
  }
  if (outer !== '' && !outer.trim()) problems.push('Memory notes/NOTES.md 为空')
  if (existsSync(root)) {
    const walk = (dir) => {
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch (error) {
        problems.push(`Memory notes 目录不可读：${relative(root, dir).replaceAll('\\', '/') || '.'}（${error?.message ?? error}）`)
        return
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        if (!entry.name.endsWith('.md')) continue
        const rel = relative(root, full).replaceAll('\\', '/')
        if (entry.name === '_index.md') problems.push(`Memory notes 禁止子索引：${rel}`)
        let content
        try {
          content = readFileSync(full, 'utf8')
        } catch (error) {
          problems.push(`笔记不可读：${rel}（${error?.message ?? error}）`)
          continue
        }
        files.push({ rel, file: full, content })
        if (rel !== 'NOTES.md' && content.trim().startsWith('MOVED TO')) {
          const m = NOTE_STUB_RE.exec(content.trim())
          if (!m) {
            problems.push(`退役笔记存根必须只有一行 MOVED TO Memory notes/<相对路径>：${rel}`)
            continue
          }
          const target = m[1].trim()
          if (target.includes('..') || target.startsWith('/') || target.includes('\\') || !target.endsWith('.md')) {
            problems.push(`退役笔记存根目标不合法：${rel} → ${target}`)
            continue
          }
          stubs.push({ rel, target })
        }
      }
    }
    walk(root)
  }
  const relSet = new Map(files.map((f) => [f.rel, f]))
  const stubSet = new Set(stubs.map((s) => s.rel))
  for (const stub of stubs) {
    if (!relSet.has(stub.target)) problems.push(`退役笔记存根指向不存在或仍是存根的笔记：${stub.rel} → ${stub.target}`)
    else if (stubSet.has(stub.target)) problems.push(`退役笔记存根指向另一个存根：${stub.rel} → ${stub.target}`)
    else if (relSet.get(stub.target).content.trim().startsWith('MOVED TO')) problems.push(`退役笔记存根指向另一个存根：${stub.rel} → ${stub.target}`)
  }
  return { ok: problems.length === 0, files: files.map((f) => f.rel), stubs, problems }
}
