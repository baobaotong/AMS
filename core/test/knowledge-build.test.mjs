import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { finalizeKnowledgeBuild, knowledgeBuildStatus, recordExtractionBatch, startKnowledgeBuild, stepKnowledgeBuild } from '../lib/knowledge-build.mjs'
import { lintWiki } from '../lib/wiki.mjs'
import { coreDir, makeTemp, makeMemoria } from './helpers.mjs'

function fixture() {
  const t = makeTemp('ams-kb-')
  const memoriaDir = join(t.dir, 'memoria')
  mkdirSync(join(memoriaDir, 'Memory wiki'), { recursive: true })
  writeFileSync(join(memoriaDir, 'Memory wiki', '_index.md'), '# 记忆地图\n', 'utf8')
  const libDir = join(memoriaDir, 'Memory wiki', '法律库')
  mkdirSync(libDir, { recursive: true })
  writeFileSync(join(libDir, 'schema.md'), '# 法律库抽取口径\n\n- 字段：条款、生效日期、来源\n', 'utf8')
  const srcDir = join(t.dir, 'sources')
  mkdirSync(srcDir, { recursive: true })
  const s1 = join(srcDir, 'a.txt')
  const s2 = join(srcDir, 'b.txt')
  writeFileSync(s1, '资料 A：第一条事实。\n', 'utf8')
  writeFileSync(s2, '资料 B：第二条事实。\n', 'utf8')
  return { ...t, memoriaDir, libDir, s1, s2 }
}

function writePage(memoriaDir, rel, { name, description = '说明', body = '正文' }) {
  const file = join(memoriaDir, 'Memory wiki', rel)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`, 'utf8')
  return file
}

test('知识 wiki 状态机：开跑校验 schema/原始资料/批次；抽取批次失败立即 aborted 不再进入后续阶段', () => {
  const t = fixture()
  try {
    const bad = startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', sources: [t.s1], batchSize: 1 })
    assert.equal(bad.status, 'extracting')
    assert.equal(bad.batches.length, 1)
    assert.throws(() => startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', sources: [t.s1] }), /已有建库状态/)
    assert.throws(() => startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '不存在库', sources: [t.s1] }), /知识库目录不存在/)
    const lib2 = join(t.memoriaDir, 'Memory wiki', '空库')
    mkdirSync(lib2, { recursive: true })
    assert.throws(() => startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '空库', sources: [t.s1] }), /缺少 schema\.md 或为空/)
    writeFileSync(join(lib2, 'schema.md'), '口径\n', 'utf8')
    assert.throws(() => startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '空库', sources: [] }), /至少需要一个 --source/)
    assert.throws(() => startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '空库', sources: ['C:\\no-such-file-ams.txt'] }), /原始资料不存在/)
    assert.throws(() => startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '../越界', sources: [t.s1] }), /知识库名不合法/)
  } finally {
    t.cleanup()
  }
  const t2 = fixture()
  try {
    const started = startKnowledgeBuild({ memoriaDir: t2.memoriaDir, library: '法律库', sources: [t2.s1, t2.s2], batchSize: 1 })
    assert.equal(started.batches.length, 2)
    const ok = recordExtractionBatch({ memoriaDir: t2.memoriaDir, library: '法律库', batchId: 'b1', ok: true })
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.remaining, ['b2'])
    const failed = recordExtractionBatch({ memoriaDir: t2.memoriaDir, library: '法律库', batchId: 'b2', ok: false, reason: '抽取模型返回空' })
    assert.equal(failed.aborted, true)
    assert.equal(failed.status, 'aborted')
    assert.match(failed.error, /b2 失败：抽取模型返回空/)
    assert.equal(knowledgeBuildStatus({ memoriaDir: t2.memoriaDir, library: '法律库' }).status, 'aborted')
    assert.throws(() => recordExtractionBatch({ memoriaDir: t2.memoriaDir, library: '法律库', batchId: 'b1', ok: true }), /建库已中止/)
    assert.throws(() => stepKnowledgeBuild({ memoriaDir: t2.memoriaDir, library: '法律库', phase: 'resolving' }), /建库已中止/)
    assert.throws(() => stepKnowledgeBuild({ memoriaDir: t2.memoriaDir, library: '不存在库', phase: 'resolving' }), /状态不存在/)
  } finally {
    t2.cleanup()
  }
})

test('知识 wiki 状态机：阶段顺序 extracting→resolving→analyzing→organizing；schema/原文/其他库只读；并发阶段禁删改名', () => {
  const t = fixture()
  try {
    // 其他知识库已有活页，根索引列出它
    writePage(t.memoriaDir, '其他库/other-page.md', { name: 'other-page', body: '其他库内容' })
    writeFileSync(join(t.memoriaDir, 'Memory wiki', '_index.md'), '# 记忆地图\n\n## 法律\n- [[other-page]] —— 其他库\n', 'utf8')
    const started = startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', sources: [t.s1], batchSize: 1 })
    // 顺序：还没完成抽取不能进入 resolving；不能跳过阶段
    assert.throws(() => stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'resolving' }), /还有抽取批次未成功/)
    assert.throws(() => stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'analyzing' }), /阶段顺序不允许/)
    recordExtractionBatch({ memoriaDir: t.memoriaDir, library: '法律库', batchId: started.batches[0].id, ok: true })
    assert.throws(() => stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'analyzing' }), /阶段顺序不允许/)
    assert.equal(stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'resolving' }).status, 'resolving')
    assert.equal(stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'analyzing' }).status, 'analyzing')
    // schema 只读：改了之后下一步校验中止
    writeFileSync(join(t.libDir, 'schema.md'), '被偷改的口径\n', 'utf8')
    assert.throws(() => stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'organizing' }), /schema\.md 在建库期间被修改/)
    assert.equal(knowledgeBuildStatus({ memoriaDir: t.memoriaDir, library: '法律库' }).status, 'aborted')
  } finally {
    t.cleanup()
  }
  // 原始资料只读
  const tSrc = fixture()
  try {
    const started = startKnowledgeBuild({ memoriaDir: tSrc.memoriaDir, library: '法律库', sources: [tSrc.s1], batchSize: 1 })
    writeFileSync(tSrc.s1, '被改的原始资料\n', 'utf8')
    assert.throws(() => recordExtractionBatch({ memoriaDir: tSrc.memoriaDir, library: '法律库', batchId: started.batches[0].id, ok: true }), /原始资料被修改/)
    assert.equal(knowledgeBuildStatus({ memoriaDir: tSrc.memoriaDir, library: '法律库' }).status, 'aborted')
  } finally {
    tSrc.cleanup()
  }
  // 并发阶段禁止删/改名库内已有文件
  const tDel = fixture()
  try {
    writePage(tDel.memoriaDir, '法律库/基础页.md', { name: '基础页' })
    const started = startKnowledgeBuild({ memoriaDir: tDel.memoriaDir, library: '法律库', sources: [tDel.s1], batchSize: 1 })
    recordExtractionBatch({ memoriaDir: tDel.memoriaDir, library: '法律库', batchId: started.batches[0].id, ok: true })
    stepKnowledgeBuild({ memoriaDir: tDel.memoriaDir, library: '法律库', phase: 'resolving' })
    writeFileSync(join(tDel.libDir, '基础页.md'), 'MOVED TO [[基础页]]\n', 'utf8') // 仍存在但内容改坏不是删；接着删掉模拟改名
    rmSync(join(tDel.libDir, '基础页.md'))
    assert.throws(() => stepKnowledgeBuild({ memoriaDir: tDel.memoriaDir, library: '法律库', phase: 'analyzing' }), /并发阶段禁止删除或改名文件：基础页\.md/)
    assert.equal(knowledgeBuildStatus({ memoriaDir: tDel.memoriaDir, library: '法律库' }).status, 'aborted')
  } finally {
    tDel.cleanup()
  }
})

test('知识 wiki 状态机收尾：finalize 跑 sweep_stubs --scope 本库 + wiki_lint，通过才 completed；其他库被改则不通过', () => {
  const t = fixture()
  try {
    writePage(t.memoriaDir, '其他库/other-page.md', { name: 'other-page', body: '其他库内容' })
    writeFileSync(join(t.memoriaDir, 'Memory wiki', '_index.md'), '# 记忆地图\n\n## 总览\n- [[other-page]] —— 其他库\n', 'utf8')
    const started = startKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', sources: [t.s1], batchSize: 1 })
    recordExtractionBatch({ memoriaDir: t.memoriaDir, library: '法律库', batchId: started.batches[0].id, ok: true })
    stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'resolving' })
    stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'analyzing' })
    // 模拟各角色产出：本库活页 + 根索引 + 本库存根 + 另一库存根（不该被本库收尾清掉）
    writePage(t.memoriaDir, '法律库/contract.md', { name: 'contract', body: '见 [[other-page]] 与 [[clause]]' })
    writePage(t.memoriaDir, '法律库/clause.md', { name: 'clause', body: '条款正文' })
    writeFileSync(join(t.libDir, 'old-page.md'), 'MOVED TO [[contract]]\n', 'utf8')
    writeFileSync(join(t.memoriaDir, 'Memory wiki', '其他库', 'other-old.md'), 'MOVED TO [[other-page]]\n', 'utf8')
    writeFileSync(join(t.memoriaDir, 'Memory wiki', '_index.md'), '# 记忆地图\n\n## 总览\n- [[other-page]] —— 其他库\n- [[contract]] —— 合同\n- [[clause]] —— 条款\n', 'utf8')
    assert.throws(() => finalizeKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库' }), /只有 organizing 阶段才能收尾/)
    stepKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库', phase: 'organizing' })
    const done = finalizeKnowledgeBuild({ memoriaDir: t.memoriaDir, library: '法律库' })
    assert.equal(done.ok, true)
    assert.equal(done.status, 'completed')
    assert.equal(done.swept.includes('法律库/old-page.md'), true)
    assert.equal(existsSync(join(t.libDir, 'old-page.md')), false)
    assert.equal(existsSync(join(t.memoriaDir, 'Memory wiki', '其他库', 'other-old.md')), true, '不能清其他库的存根')
    assert.equal(lintWiki(t.memoriaDir).ok, true, lintWiki(t.memoriaDir).problems.join('；'))
    assert.equal(knowledgeBuildStatus({ memoriaDir: t.memoriaDir, library: '法律库' }).status, 'completed')
  } finally {
    t.cleanup()
  }
  // 其他知识库被改动 → 收尾失败并 aborted
  const tOther = fixture()
  try {
    writePage(tOther.memoriaDir, '其他库/other-page.md', { name: 'other-page', body: '其他库内容' })
    writeFileSync(join(tOther.memoriaDir, 'Memory wiki', '_index.md'), '# 记忆地图\n\n## 总览\n- [[other-page]] —— 其他库\n', 'utf8')
    const started = startKnowledgeBuild({ memoriaDir: tOther.memoriaDir, library: '法律库', sources: [tOther.s1], batchSize: 1 })
    recordExtractionBatch({ memoriaDir: tOther.memoriaDir, library: '法律库', batchId: started.batches[0].id, ok: true })
    stepKnowledgeBuild({ memoriaDir: tOther.memoriaDir, library: '法律库', phase: 'resolving' })
    stepKnowledgeBuild({ memoriaDir: tOther.memoriaDir, library: '法律库', phase: 'analyzing' })
    stepKnowledgeBuild({ memoriaDir: tOther.memoriaDir, library: '法律库', phase: 'organizing' })
    writePage(tOther.memoriaDir, '其他库/other-page.md', { name: 'other-page', body: '被别的运行改了' })
    assert.throws(() => finalizeKnowledgeBuild({ memoriaDir: tOther.memoriaDir, library: '法律库' }), /其他知识库\/wiki 页面被修改/)
    assert.equal(knowledgeBuildStatus({ memoriaDir: tOther.memoriaDir, library: '法律库' }).status, 'aborted')
  } finally {
    tOther.cleanup()
  }
  // 机械检查没过：不标 completed，保持 organizing 并记录错误
  const tBad = fixture()
  try {
    const started = startKnowledgeBuild({ memoriaDir: tBad.memoriaDir, library: '法律库', sources: [tBad.s1], batchSize: 1 })
    recordExtractionBatch({ memoriaDir: tBad.memoriaDir, library: '法律库', batchId: started.batches[0].id, ok: true })
    stepKnowledgeBuild({ memoriaDir: tBad.memoriaDir, library: '法律库', phase: 'resolving' })
    stepKnowledgeBuild({ memoriaDir: tBad.memoriaDir, library: '法律库', phase: 'analyzing' })
    stepKnowledgeBuild({ memoriaDir: tBad.memoriaDir, library: '法律库', phase: 'organizing' })
    writePage(tBad.memoriaDir, '法律库/bad-page.md', { name: 'bad-page', body: '见 [[不存在]]' })
    writeFileSync(join(tBad.memoriaDir, 'Memory wiki', '_index.md'), '# 记忆地图\n\n## 总览\n- [[bad-page]] —— 坏页\n', 'utf8')
    assert.throws(() => finalizeKnowledgeBuild({ memoriaDir: tBad.memoriaDir, library: '法律库' }), /wiki 机械检查未通过/)
    const status = knowledgeBuildStatus({ memoriaDir: tBad.memoriaDir, library: '法律库' })
    assert.equal(status.status, 'organizing')
    assert.match(status.last_finalize_error, /死链/)
  } finally {
    tBad.cleanup()
  }
})

test('知识 wiki 命令行：knowledge-start/batch/step/finalize/status 走确定性核心并如实返回退出码', () => {
  const t = fixture()
  try {
    const cli = join(coreDir, 'bin', 'ams.mjs')
    const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', windowsHide: true })
    const started = run('knowledge-start', t.memoriaDir, '--library', '法律库', '--source', t.s1, '--source', t.s2, '--batch-size', '1')
    assert.equal(started.status, 0, started.stderr)
    const startOut = JSON.parse(started.stdout)
    assert.equal(startOut.batches.length, 2)
    const b1 = run('knowledge-batch', t.memoriaDir, '--library', '法律库', '--batch', 'b1', '--ok')
    assert.equal(b1.status, 0, b1.stderr)
    const b2 = run('knowledge-batch', t.memoriaDir, '--library', '法律库', '--batch', 'b2', '--fail', '--reason', '资料损坏')
    assert.equal(b2.status, 1)
    assert.match(b2.stdout, /aborted/)
    const status = run('knowledge-status', t.memoriaDir, '--library', '法律库')
    assert.equal(status.status, 0)
    assert.equal(JSON.parse(status.stdout).status, 'aborted')
    const invalid = run('knowledge-batch', t.memoriaDir, '--library', '法律库', '--batch', 'b1', '--ok', '--fail')
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /--ok 或 --fail/)
    // 状态文件损坏 → 大声失败非零
    writeFileSync(join(t.memoriaDir, 'Dreaming', 'knowledge-builds', '法律库.json'), '{broken', 'utf8')
    const broken = run('knowledge-status', t.memoriaDir, '--library', '法律库')
    assert.equal(broken.status, 1)
    assert.match(broken.stderr, /状态损坏/)
    // 迁移：把 core 单独拷到新目录，用新路径 CLI 也能跑（自带 Python 正本）
    const fresh = makeTemp('ams-kb-migrate-')
    try {
      const freshCore = join(fresh.dir, 'core')
      cpSync(coreDir, freshCore, { recursive: true })
      const freshCli = join(freshCore, 'bin', 'ams.mjs')
      const out = execFileSync(process.execPath, [freshCli, 'lint-wiki', t.memoriaDir], { encoding: 'utf8' })
      assert.match(out, /机械检查|通过|未通过/)
      assert.equal(existsSync(join(freshCore, 'bin', 'wiki_checks.py')), true)
    } finally {
      fresh.cleanup()
    }
  } finally {
    t.cleanup()
  }
})
