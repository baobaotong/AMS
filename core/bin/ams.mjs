#!/usr/bin/env node
// AMS 共享核心的只读/确定性小命令行：不调模型、不联网。
//   node ams.mjs lint-wiki [记忆目录]        机械检查 Memory wiki（frontmatter、_index.md、死链、存根）；通过退出码 0，失败 1
//   node ams.mjs sweep-stubs [记忆目录] [--scope 库名/子目录]  清掉只剩一行 MOVED TO [[...]] 的退役存根（知识 wiki 收尾用；--scope 限定只清该库）
//   node ams.mjs trace <会话号> [--memoria 目录]   只读查看某场会话的原文（身份卡 + 全部记录）
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lintWiki, sweepStubs } from '../lib/wiki.mjs'

function usage() {
  console.log([
    '用法：',
    '  node ams.mjs lint-wiki [记忆目录]',
    '  node ams.mjs sweep-stubs [记忆目录] [--scope 库名/子目录]',
    '  node ams.mjs trace <会话号> [--memoria 目录]',
    '记忆目录省略时用 %USERPROFILE%\\.agents\\memoria（~/.agents/memoria）。',
  ].join('\n'))
}

function defaultMemoria() {
  return join(homedir(), '.agents', 'memoria')
}

function parseMemoria(args) {
  const rest = [...args]
  const at = rest.indexOf('--memoria')
  if (at >= 0) {
    const dir = rest[at + 1]
    rest.splice(at, 2)
    if (!dir) throw new Error('--memoria 后面要跟记忆目录')
    return { memoriaDir: dir, rest }
  }
  return { memoriaDir: null, rest }
}

const args = process.argv.slice(2)
const command = args[0]
if (!command || command === '--help' || command === '-h' || command === 'help') {
  usage()
  process.exit(command ? 0 : 1)
}

try {
  const parsed = parseMemoria(args.slice(1))
  const memoriaDir = parsed.memoriaDir ?? (parsed.rest[0] && !parsed.rest[0].startsWith('-') && command !== 'trace' ? parsed.rest[0] : defaultMemoria())
  if (!existsSync(memoriaDir)) {
    console.error(`记忆目录不存在：${memoriaDir}`)
    process.exit(1)
  }
  if (command === 'lint-wiki') {
    const result = lintWiki(memoriaDir)
    console.log(`_index.md 条目数：${result.entries}`)
    console.log(`活跃页：${result.activeSlugs.length}；存根：${result.stubSlugs.length}`)
    if (result.ok) {
      console.log('✓ Memory wiki 机械检查通过')
      process.exit(0)
    }
    console.error(`✗ Memory wiki 机械检查未通过（${result.problems.length} 项）：`)
    for (const problem of result.problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  if (command === 'sweep-stubs') {
    const rest = [...parsed.rest]
    let scope = ''
    const at = rest.indexOf('--scope')
    if (at >= 0) {
      scope = String(rest[at + 1] ?? '').trim()
      rest.splice(at, 2)
      if (!scope) throw new Error('--scope 后面要跟 Memory wiki 下的库名或子目录')
    }
    const removed = sweepStubs(memoriaDir, { scope })
    console.log(removed.length === 0 ? '没有需要清理的退役存根。' : `已清掉 ${removed.length} 个存根：\n${removed.map((r) => `  - ${r}`).join('\n')}`)
    process.exit(0)
  }
  if (command === 'trace') {
    const wanted = String(parsed.rest[0] ?? '').trim()
    if (!wanted) {
      console.error('trace 要跟一个会话号（或原文文件名）。')
      process.exit(1)
    }
    const dir = join(memoriaDir, 'Raw materials', '会话原文')
    const file = join(dir, wanted.endsWith('.md') ? wanted : `${wanted}.md`)
    if (!existsSync(file)) {
      console.error(`找不到这场会话的原文：${file}`)
      process.exit(1)
    }
    process.stdout.write(readFileSync(file, 'utf8'))
    process.exit(0)
  }
  console.error(`未知命令：${command}`)
  usage()
  process.exit(1)
} catch (error) {
  console.error(`AMS 命令行出错：${error?.message ?? error}`)
  process.exit(1)
}
