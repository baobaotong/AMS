// AMS 共享核心：Memory wiki 的确定性机械检查（不靠提示词）：frontmatter、根 _index.md 完整准确、死链、存根。
import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { basename, join, relative } from 'node:path'

const NON_PAGES = new Set(['_index.md', '检索手册.md', 'schema.md'])
export const WIKI_PAGE_MAX_BYTES = 100 * 1024

export function parseFrontmatter(text) {
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text)
  if (!m) return { data: null, body: text }
  const data = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
    if (!kv) continue
    let value = kv[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    data[kv[1]] = value
  }
  return { data, body: text.slice(m[0].length) }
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

export function listWikiPages(memoriaDir) {
  const root = wikiRoot(memoriaDir)
  const pages = []
  if (!existsSync(root)) return { root, pages, indexFile: join(root, '_index.md') }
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
      if (NON_PAGES.has(entry.name)) continue
      let content
      try {
        content = readFileSync(full, 'utf8')
      } catch {
        continue
      }
      pages.push({
        file: full,
        rel: relative(root, full).replaceAll('\\', '/'),
        slug: basename(entry.name, '.md'),
        content,
        stub: isStubText(content),
      })
    }
  }
  walk(root)
  return { root, pages, indexFile: join(root, '_index.md') }
}

export function lintWiki(memoriaDir) {
  const { root, pages, indexFile } = listWikiPages(memoriaDir)
  const problems = []
  const active = new Map()
  const stubs = new Map()
  for (const page of pages) {
    if (page.stub) {
      const target = /MOVED TO \[\[([^\]\r\n]+)\]\]/.exec(page.content.trim())?.[1]?.trim() ?? ''
      stubs.set(page.slug, target)
      continue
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
    for (const line of indexText.split(/\r?\n/)) {
      for (const target of linkTargets(line)) {
        if (!entrySet.has(target)) {
          entrySet.add(target)
          entryOrder.push(target)
        }
      }
    }
    for (const slug of entryOrder) {
      if (!active.has(slug)) problems.push(`_index.md 条目指向不存在或已退役的页：[[${slug}]]`)
    }
    for (const slug of active.keys()) {
      if (!entrySet.has(slug)) problems.push(`活跃页没有 _index.md 条目：[[${slug}]]`)
    }
  }
  for (const page of active.values()) {
    const { data, body } = parseFrontmatter(page.content)
    if (!data) {
      problems.push(`缺少 frontmatter：${page.rel}`)
    } else {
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
export function sweepStubs(memoriaDir) {
  const { pages } = listWikiPages(memoriaDir)
  const removed = []
  for (const page of pages) {
    if (!page.stub) continue
    try {
      // 删除前再次确认仍是存根。
      if (!isStubText(readFileSync(page.file, 'utf8'))) continue
      unlinkSync(page.file)
      removed.push(page.rel)
    } catch {
      // ignore
    }
  }
  return removed
}
