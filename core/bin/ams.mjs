#!/usr/bin/env node
// AMS 共享核心的只读/确定性小命令行：不调模型、不联网。
//   node ams.mjs lint-wiki [记忆目录]        机械检查 Memory wiki（跑确定性 Python wiki_lint：frontmatter、_index.md、死链、存根、100KB）；通过退出码 0，失败 1
//   node ams.mjs lint-notes [记忆目录]       机械检查 Memory notes（NOTES.md、子索引、退役存根、来源会话标注）；通过退出码 0，失败 1
//   node ams.mjs sweep-stubs [记忆目录] [--scope 库名/子目录]  清掉只剩一行 MOVED TO [[...]] 的退役存根（知识 wiki 收尾用；--scope 限定只清该库）
//   node ams.mjs trace <会话号> [--memoria 目录]   只读查看某场会话的原文（身份卡 + 全部记录）
//   node ams.mjs knowledge-start [记忆目录] --library <库名> --source <原始资料文件> [--source ...] [--batch-size N]
//   node ams.mjs knowledge-batch [记忆目录] --library <库名> --batch <批次id> (--ok | --fail [--reason 原因])
//   node ams.mjs knowledge-step [记忆目录] --library <库名> --phase resolving|analyzing|organizing
//   node ams.mjs knowledge-finalize [记忆目录] --library <库名>
//   node ams.mjs knowledge-status [记忆目录] --library <库名>
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lintNotes, lintWiki, sweepStubs } from '../lib/wiki.mjs'
import { finalizeKnowledgeBuild, knowledgeBuildStatus, recordExtractionBatch, startKnowledgeBuild, stepKnowledgeBuild } from '../lib/knowledge-build.mjs'

function usage() {
  console.log([
    '用法：',
    '  node ams.mjs lint-wiki [记忆目录]',
    '  node ams.mjs lint-notes [记忆目录]',
    '  node ams.mjs sweep-stubs [记忆目录] [--scope 库名/子目录]',
    '  node ams.mjs trace <会话号> [--memoria 目录]',
    '  node ams.mjs knowledge-start [记忆目录] --library <库名> --source <资料文件> [--source ...] [--batch-size N]',
    '  node ams.mjs knowledge-batch [记忆目录] --library <库名> --batch <b1> (--ok | --fail [--reason 原因])',
    '  node ams.mjs knowledge-step [记忆目录] --library <库名> --phase resolving|analyzing|organizing',
    '  node ams.mjs knowledge-finalize [记忆目录] --library <库名>',
    '  node ams.mjs knowledge-status [记忆目录] --library <库名>',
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

function readOptions(rest, repeat = []) {
  const opts = {}
  const repeated = new Set(repeat)
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    if (key === 'ok' || key === 'fail') {
      opts[key] = true
      continue
    }
    const value = rest[i + 1]
    if (value === undefined || (value.startsWith('--') && key !== 'reason')) throw new Error(`--${key} 后面要跟参数`)
    i += 1
    if (repeated.has(key)) (opts[key] ??= []).push(value)
    else opts[key] = value
  }
  return opts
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
  if (command === 'lint-notes') {
    const result = lintNotes(memoriaDir)
    console.log(`笔记文件：${result.files.length}；退役存根：${result.stubs.length}`)
    for (const warning of result.warnings ?? []) console.log(`  · ${warning}`)
    if (result.ok) {
      console.log('✓ Memory notes 机械检查通过')
      process.exit(0)
    }
    console.error(`✗ Memory notes 机械检查未通过（${result.problems.length} 项）：`)
    for (const problem of result.problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  if (command.startsWith('knowledge-')) {
    const opts = readOptions(parsed.rest, ['source'])
    const library = String(opts.library ?? '').trim()
    if (!library) throw new Error('需要 --library <库名>')
    let result
    if (command === 'knowledge-start') {
      result = startKnowledgeBuild({
        memoriaDir,
        library,
        sources: Array.isArray(opts.source) ? opts.source : opts.source ? [opts.source] : [],
        batchSize: opts['batch-size'] ? Number(opts['batch-size']) : 20,
      })
    } else if (command === 'knowledge-batch') {
      if (!opts.batch) throw new Error('需要 --batch <批次id>')
      if (Boolean(opts.ok) === Boolean(opts.fail)) throw new Error('必须且只能指定 --ok 或 --fail 之一')
      result = recordExtractionBatch({ memoriaDir, library, batchId: String(opts.batch), ok: Boolean(opts.ok), reason: String(opts.reason ?? '') })
    } else if (command === 'knowledge-step') {
      if (!opts.phase) throw new Error('需要 --phase resolving|analyzing|organizing')
      result = stepKnowledgeBuild({ memoriaDir, library, phase: String(opts.phase) })
    } else if (command === 'knowledge-finalize') {
      result = finalizeKnowledgeBuild({ memoriaDir, library })
    } else if (command === 'knowledge-status') {
      result = knowledgeBuildStatus({ memoriaDir, library })
    } else {
      throw new Error(`未知命令：${command}`)
    }
    console.log(JSON.stringify(result, null, 2))
    process.exit(result && result.ok === false && result.aborted ? 1 : 0)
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
