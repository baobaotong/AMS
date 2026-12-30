// AMS 共享核心：知识 wiki 建库的确定性状态机/执行器（不靠提示词自觉）。
// 负责：开始前校验 schema 存在且只读哈希；记录抽取批次，任一批失败立即锁定 aborted；
// 强制阶段顺序 extracting→resolving→analyzing→organizing→completed；
// 并发阶段禁止删文件/改名（受保护文件缺失即中止）；其他知识库文件哈希不变；
// 收尾跑 sweep-stubs --scope 本库 + lint-wiki，全通过才 completed。
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { atomicWriteFile } from './fsutil.mjs'
import { lintWiki, sweepStubs, wikiRoot } from './wiki.mjs'

const LIBRARY_RE = /^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff._-]*$/
const PHASES = ['extracting', 'resolving', 'analyzing', 'organizing']

export function knowledgeStateDir(memoriaDir) {
  return join(memoriaDir, 'Dreaming', 'knowledge-builds')
}

export function knowledgeStateFile(memoriaDir, library) {
  assertLibrary(library)
  return join(knowledgeStateDir(memoriaDir), `${library}.json`)
}

export function assertLibrary(library) {
  const name = String(library ?? '').trim()
  if (!name || !LIBRARY_RE.test(name) || name.includes('..')) {
    throw new Error(`知识库名不合法：${JSON.stringify(library)}（只允许字母/数字/中文/._-，不能含路径分隔符）`)
  }
  return name
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

export function hashFile(file) {
  return sha256(readFileSync(file))
}

function listFiles(dir, root = dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) listFiles(full, root, out)
    else out.push(relative(root, full).replaceAll('\\', '/'))
  }
  return out
}

function libraryDir(memoriaDir, library) {
  return join(wikiRoot(memoriaDir), library)
}

function snapshotDir(dir) {
  const map = {}
  for (const rel of listFiles(dir)) map[rel] = hashFile(join(dir, rel))
  return map
}

function snapshotOtherWiki(memoriaDir, library) {
  const root = wikiRoot(memoriaDir)
  const out = {}
  for (const rel of listFiles(root)) {
    if (rel === '_index.md') continue
    if (rel === library || rel.startsWith(`${library}/`)) continue
    // 只要求其他知识库/经验 wiki 页不被改动；根 _index.md 由 organizer 允许整理。
    out[rel] = hashFile(join(root, rel))
  }
  return out
}

function writeState(memoriaDir, library, state) {
  state.updated_at = new Date().toISOString()
  atomicWriteFile(knowledgeStateFile(memoriaDir, library), `${JSON.stringify(state, null, 2)}\n`)
}

function readStateOrThrow(memoriaDir, library) {
  const file = knowledgeStateFile(memoriaDir, library)
  if (!existsSync(file)) throw new Error(`知识 wiki 建库状态不存在：${file}（先运行 knowledge-start）`)
  let state
  try {
    state = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`知识 wiki 建库状态损坏：${file}（${error?.message ?? error}）`)
  }
  if (!state || state.version !== 1 || state.library !== assertLibrary(library)) throw new Error(`知识 wiki 建库状态结构不合法：${file}`)
  return state
}

function failState(memoriaDir, library, state, reason) {
  state.status = 'aborted'
  state.error = String(reason)
  writeState(memoriaDir, library, state)
  return new Error(String(reason))
}

export function verifyBuildInvariants(memoriaDir, state) {
  const problems = []
  const schemaPath = join(memoriaDir, state.schemaPath)
  if (!existsSync(schemaPath)) problems.push(`schema.md 缺失：${state.schemaPath}`)
  else if (hashFile(schemaPath) !== state.schema.sha256) problems.push('schema.md 在建库期间被修改（必须只读）')
  for (const src of state.sources ?? []) {
    if (!existsSync(src.path)) problems.push(`原始资料缺失：${src.path}`)
    else if (hashFile(src.path) !== src.sha256) problems.push(`原始资料被修改（必须只读）：${src.path}`)
  }
  const root = wikiRoot(memoriaDir)
  for (const [rel, hash] of Object.entries(state.otherWikiFiles ?? {})) {
    const file = join(root, rel)
    if (!existsSync(file)) problems.push(`其他知识库/wiki 页面被删除或改名：${rel}`)
    else if (hashFile(file) !== hash) problems.push(`其他知识库/wiki 页面被修改：${rel}`)
  }
  if (state.status === 'extracting' || state.status === 'resolving' || state.status === 'analyzing') {
    const libRoot = libraryDir(memoriaDir, state.library)
    for (const rel of state.protectedFiles ?? []) {
      if (!existsSync(join(libRoot, rel))) problems.push(`并发阶段禁止删除或改名文件：${rel}`)
    }
  }
  return problems
}

export function startKnowledgeBuild({ memoriaDir, library, sources = [], batchSize = 20, now = new Date() }) {
  const lib = assertLibrary(library)
  const stateFile = knowledgeStateFile(memoriaDir, lib)
  if (existsSync(stateFile)) throw new Error(`该知识库已有建库状态：${stateFile}（先查看状态或另选库名）`)
  const libDir = libraryDir(memoriaDir, lib)
  if (!existsSync(libDir)) throw new Error(`知识库目录不存在：${libDir}（先创建并写入定稿 schema.md）`)
  const schemaPath = join(libDir, 'schema.md')
  if (!existsSync(schemaPath) || !readFileSync(schemaPath, 'utf8').trim()) throw new Error(`缺少 schema.md 或为空：${schemaPath}`)
  const sourceList = (Array.isArray(sources) ? sources : [sources]).map((s) => String(s ?? '').trim()).filter(Boolean)
  if (sourceList.length === 0) throw new Error('至少需要一个 --source 原始资料文件')
  const size = Math.max(1, Math.min(200, Number(batchSize) || 20))
  const sourceRecords = sourceList.map((s) => {
    const abs = resolve(s)
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`原始资料不存在或不是文件：${s}`)
    return { path: abs, name: abs.split(/[\\/]/).pop(), sha256: hashFile(abs) }
  })
  const batches = []
  for (let i = 0; i < sourceRecords.length; i += size) batches.push({ id: `b${batches.length + 1}`, files: sourceRecords.slice(i, i + size).map((r) => r.name), status: 'pending' })
  const state = {
    version: 1,
    library: lib,
    status: 'extracting',
    schemaPath: relative(memoriaDir, schemaPath).replaceAll('\\', '/'),
    schema: { sha256: hashFile(schemaPath) },
    sources: sourceRecords,
    batches,
    protectedFiles: listFiles(libDir),
    otherWikiFiles: snapshotOtherWiki(memoriaDir, lib),
    history: [{ at: now.toISOString(), event: 'start', batches: batches.length }],
    created_at: now.toISOString(),
  }
  writeState(memoriaDir, lib, state)
  return { ok: true, library: lib, status: state.status, schema: state.schemaPath, sources: sourceRecords.map((r) => r.name), batches }
}

export function recordExtractionBatch({ memoriaDir, library, batchId, ok, reason = '', now = new Date() }) {
  const lib = assertLibrary(library)
  const state = readStateOrThrow(memoriaDir, lib)
  if (state.status === 'aborted') throw new Error(`建库已中止：${state.error}`)
  if (state.status !== 'extracting') throw new Error(`当前状态 ${state.status}，不能记录抽取批次结果`)
  const batch = state.batches.find((b) => b.id === batchId)
  if (!batch) throw new Error(`未知批次：${batchId}（现有：${state.batches.map((b) => b.id).join('、')}）`)
  if (batch.status !== 'pending') throw new Error(`批次 ${batchId} 已记录过结果：${batch.status}`)
  const problems = verifyBuildInvariants(memoriaDir, state)
  if (problems.length > 0) throw failState(memoriaDir, lib, state, problems.join('；'))
  batch.status = ok ? 'done' : 'failed'
  state.history.push({ at: now.toISOString(), event: 'extractor-batch', batchId, ok: Boolean(ok), reason: reason || undefined })
  if (!ok) {
    state.status = 'aborted'
    state.error = `extractor 批次 ${batchId} 失败：${reason || '未说明原因'}；整次建库立即中止，不进入后续阶段`
    writeState(memoriaDir, lib, state)
    return { ok: false, status: state.status, aborted: true, error: state.error, library: lib }
  }
  writeState(memoriaDir, lib, state)
  const remaining = state.batches.filter((b) => b.status === 'pending').map((b) => b.id)
  return { ok: true, status: state.status, batch: batchId, remaining, library: lib }
}

export function stepKnowledgeBuild({ memoriaDir, library, phase, now = new Date() }) {
  const lib = assertLibrary(library)
  const state = readStateOrThrow(memoriaDir, lib)
  if (state.status === 'aborted') throw new Error(`建库已中止：${state.error}`)
  if (state.status === 'completed') throw new Error('建库已完成，不能再切换阶段')
  const order = { extracting: 0, resolving: 1, analyzing: 2, organizing: 3 }
  if (!(phase in order)) throw new Error(`未知阶段：${phase}（允许：resolving、analyzing、organizing）`)
  if (order[phase] !== order[state.status] + 1) throw new Error(`阶段顺序不允许：${state.status} → ${phase}（必须按 extracting→resolving→analyzing→organizing）`)
  if (phase === 'resolving') {
    const pending = state.batches.filter((b) => b.status !== 'done')
    if (pending.length > 0) throw new Error(`还有抽取批次未成功：${pending.map((b) => b.id).join('、')}；不能进入 resolving`)
  }
  const problems = verifyBuildInvariants(memoriaDir, state)
  if (problems.length > 0) throw failState(memoriaDir, lib, state, problems.join('；'))
  if (phase === 'analyzing') {
    // 进入核对（并发）阶段前，把当前已存在的库内文件全部列为受保护，核对阶段不得删除/改名。
    state.protectedFiles = listFiles(libraryDir(memoriaDir, lib))
  }
  state.status = phase
  state.history.push({ at: now.toISOString(), event: 'phase', phase })
  writeState(memoriaDir, lib, state)
  return { ok: true, library: lib, status: state.status }
}

export function finalizeKnowledgeBuild({ memoriaDir, library, now = new Date() }) {
  const lib = assertLibrary(library)
  const state = readStateOrThrow(memoriaDir, lib)
  if (state.status === 'aborted') throw new Error(`建库已中止：${state.error}`)
  if (state.status === 'completed') return { ok: true, library: lib, status: 'completed', entries: state.final?.entries ?? 0, swept: state.final?.swept ?? [] }
  if (state.status !== 'organizing') throw new Error(`当前状态 ${state.status}，只有 organizing 阶段才能收尾`)
  verifyBuildInvariantsCheck(memoriaDir, lib, state)
  let swept
  try {
    swept = sweepStubs(memoriaDir, { scope: lib })
  } catch (error) {
    state.last_finalize_error = `清除本库存根失败：${error?.message ?? error}`
    writeState(memoriaDir, lib, state)
    throw new Error(state.last_finalize_error)
  }
  const lint = lintWiki(memoriaDir)
  if (!lint.ok) {
    state.last_finalize_error = `wiki 机械检查未通过：${(lint.problems ?? ['未知原因']).slice(0, 8).join('；')}`
    writeState(memoriaDir, lib, state)
    throw new Error(state.last_finalize_error)
  }
  // 收尾后再次确认 schema/原始资料/其他知识库未被改动。
  verifyBuildInvariantsCheck(memoriaDir, lib, state)
  state.status = 'completed'
  delete state.last_finalize_error
  state.final = { at: now.toISOString(), entries: lint.entries, active: lint.activeSlugs.length, stubs: lint.stubSlugs.length, swept }
  state.history.push({ at: now.toISOString(), event: 'finalize', entries: lint.entries, swept })
  writeState(memoriaDir, lib, state)
  return { ok: true, library: lib, status: 'completed', entries: lint.entries, active: lint.activeSlugs.length, stubs: lint.stubSlugs.length, swept }
}

function verifyBuildInvariantsCheck(memoriaDir, lib, state) {
  const problems = verifyBuildInvariants(memoriaDir, state)
  if (problems.length > 0) throw failState(memoriaDir, lib, state, problems.join('；'))
}

export function knowledgeBuildStatus({ memoriaDir, library }) {
  const lib = assertLibrary(library)
  const state = readStateOrThrow(memoriaDir, lib)
  return {
    ok: true,
    library: lib,
    status: state.status,
    batches: state.batches.map((b) => ({ id: b.id, status: b.status, files: b.files })),
    error: state.error,
    final: state.final,
    last_finalize_error: state.last_finalize_error,
  }
}

export function listKnowledgeBuilds(memoriaDir) {
  const dir = knowledgeStateDir(memoriaDir)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
}
