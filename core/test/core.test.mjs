import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile, cleanupStaleTemps, optimisticEdit, readTextIfExists, appendText, verifiedWriteFile } from '../lib/fsutil.mjs'
import { MEMORY_MAX_BYTES, MEMORY_MAX_LINES, capMemoryText, measureText, memoryBackupFile, readMemory, selfHealMemory } from '../lib/memo.mjs'
import { DEFAULT_SYSTEM_CONFIG, expandPath, isValidTime, loadHostConfig, loadSystemConfig, parseTimeToMinutes } from '../lib/config.mjs'
import { readState, writeState, setSessionStatus, emptyState } from '../lib/state.mjs'
import { parseIdentityCard, selectPending, scanRawSessions } from '../lib/select.mjs'
import { parseRecordBlocks, extractEvidence, noteFilesBySession, prepareAnalyzerContext } from '../lib/evidence.mjs'
import { actualCost, estimateAnalyzerRecord, estimateRun, modelLabel, normalizePrice, tokensToCost } from '../lib/cost.mjs'
import { lintNotes, lintWiki, parseFrontmatter, sweepStubs } from '../lib/wiki.mjs'
import { gitBackup, gitLogCount } from '../lib/git.mjs'
import { writeReport, renderReport } from '../lib/report.mjs'
import { isNightlyDue, parseOrganizerJson, outputText, fillTemplate } from '../lib/dreaming.mjs'
import { makeTemp, makeMemoria, writeRawSession } from './helpers.mjs'

test('atomicWriteFile 写入并可读回，遗留临时文件会被清理', () => {
  const t = makeTemp()
  try {
    const file = join(t.dir, 'a.md')
    atomicWriteFile(file, '第一版')
    assert.equal(readFileSync(file, 'utf8'), '第一版')
    atomicWriteFile(file, '第二版')
    assert.equal(readFileSync(file, 'utf8'), '第二版')
    writeFileSync(join(t.dir, '.a.md.ams-tmp-999-deadbeef'), 'half')
    const removed = cleanupStaleTemps(t.dir)
    assert.equal(removed.length, 1)
    assert.deepEqual(readdirSync(t.dir), ['a.md'])
  } finally {
    t.cleanup()
  }
})

test('verifiedWriteFile 写完读回校验最多三轮：前两轮读回不一致会重试，第三轮成功；三轮仍失败如实返回', () => {
  const t = makeTemp()
  try {
    const file = join(t.dir, 'x.md')
    let calls = 0
    const res = verifiedWriteFile(file, 'good', {
      writeImpl: (f, c) => {
        calls += 1
        writeFileSync(f, calls < 3 ? 'corrupt' : c, 'utf8')
      },
    })
    assert.equal(res.ok, true)
    assert.equal(res.attempts, 3)
    assert.equal(calls, 3)
    assert.equal(readFileSync(file, 'utf8'), 'good')
    const res2 = verifiedWriteFile(file, 'final', { writeImpl: (f) => writeFileSync(f, 'corrupt', 'utf8') })
    assert.equal(res2.ok, false)
    assert.equal(res2.attempts, 3)
    assert.match(res2.error, /第 3 轮/)
    // 默认原子写正常路径一轮通过
    const ok = verifiedWriteFile(join(t.dir, 'y.md'), '内容')
    assert.equal(ok.ok, true)
    assert.equal(ok.attempts, 1)
  } finally {
    t.cleanup()
  }
})

test('读取不存在的文件返回 null，appendText 自动建目录', () => {
  const t = makeTemp()
  try {
    assert.equal(readTextIfExists(join(t.dir, 'none.md')), null)
    appendText(join(t.dir, 'x', 'y.md'), 'hi')
    assert.equal(readFileSync(join(t.dir, 'x', 'y.md'), 'utf8'), 'hi')
  } finally {
    t.cleanup()
  }
})

test('乐观合并：写入后被别的写者覆盖，会基于最新内容合并两边的行直到都在', () => {
  const t = makeTemp()
  try {
    const file = join(t.dir, 'shared.md')
    writeFileSync(file, '# 共享\n', 'utf8')
    let interfered = false
    const result = optimisticEdit(file, (before) => {
      const line = '- 我的事实：FOO=1'
      return before.includes(line) ? before : `${before.trimEnd()}\n${line}\n`
    }, {
      onBeforeReadback() {
        if (interfered) return
        interfered = true
        // 模拟另一个 analyzer 在原子替换之后、读回之前覆盖了文件。
        writeFileSync(file, '# 共享\n- 别人的事实：BAR=2\n', 'utf8')
      },
    })
    assert.equal(result.ok, true)
    assert.equal(result.attempts >= 2, true)
    const final = readFileSync(file, 'utf8')
    assert.match(final, /别人的事实：BAR=2/)
    assert.match(final, /我的事实：FOO=1/)
  } finally {
    t.cleanup()
  }
})

test('MEMORY.md：200 行上限与 25KB 上限先到为准；缺失/为空/超限各有大声状态', () => {
  const t = makeTemp()
  try {
    const missing = readMemory(join(t.dir, 'none'))
    assert.equal(missing.status, 'missing')
    assert.equal(missing.ok, false)
    assert.match(missing.message, /缺失/)

    mkdirSync(join(t.dir, 'empty'), { recursive: true })
    writeFileSync(join(t.dir, 'empty', 'MEMORY.md'), '  \n')
    const empty = readMemory(join(t.dir, 'empty'))
    assert.equal(empty.status, 'empty')
    assert.equal(empty.ok, false)
    assert.equal(empty.injected, null)

    atomicWriteFile(join(t.dir, 'ok', 'MEMORY.md'), '# 索引\n- [[a]] 线索\n')
    const ok = readMemory(join(t.dir, 'ok'))
    assert.equal(ok.ok, true)
    assert.equal(ok.status, 'ok')
    assert.equal(measureText('# 索引\n- [[a]] 线索\n').lines, 2)

    const many = Array.from({ length: 201 }, (_, i) => `第${i + 1}行`).join('\n')
    assert.equal(measureText(many).lines, 201)
    assert.equal(measureText(many).withinLimit, false)
    atomicWriteFile(join(t.dir, 'lines', 'MEMORY.md'), many)
    const overLines = readMemory(join(t.dir, 'lines'))
    assert.equal(overLines.status, 'over_limit')
    assert.equal(overLines.ok, false)
    assert.equal(overLines.injected.split('\n').length, MEMORY_MAX_LINES)
    assert.match(overLines.message, /超过上限/)

    const big = '中'.repeat(Math.ceil(MEMORY_MAX_BYTES / 3 * 1.3))
    assert.equal(measureText(big).withinLimit, false)
    const capped = capMemoryText(big)
    assert.equal(Buffer.byteLength(capped, 'utf8') <= MEMORY_MAX_BYTES, true)
    assert.equal(capped.includes('\uFFFD'), false)
    atomicWriteFile(join(t.dir, 'bytes', 'MEMORY.md'), big)
    const overBytes = readMemory(join(t.dir, 'bytes'))
    assert.equal(overBytes.status, 'over_limit')
    assert.equal(overBytes.ok, false)
    assert.equal(Buffer.byteLength(overBytes.injected, 'utf8') <= MEMORY_MAX_BYTES, true)
  } finally {
    t.cleanup()
  }
})

test('共享系统配置：缺失用默认值，非法字段回退并记 warning', () => {
  const t = makeTemp()
  try {
    const missing = loadSystemConfig(t.dir)
    assert.deepEqual(missing.config, DEFAULT_SYSTEM_CONFIG)
    assert.equal(missing.fileExists, false)
    writeFileSync(join(t.dir, 'config.json'), JSON.stringify({ nightly_time: '25:99', budget_cap_cny: -1, dreaming_host: '' }))
    const bad = loadSystemConfig(t.dir)
    assert.deepEqual(bad.config, DEFAULT_SYSTEM_CONFIG)
    assert.equal(bad.warnings.length, 3)
    writeFileSync(join(t.dir, 'config.json'), JSON.stringify({ nightly_time: '04:30', budget_cap_cny: 12.5, dreaming_host: 'dsh' }))
    const good = loadSystemConfig(t.dir)
    assert.deepEqual(good.config, { nightly_time: '04:30', budget_cap_cny: 12.5, dreaming_host: 'dsh' })
    assert.equal(isValidTime('4:30'), true)
    assert.equal(isValidTime('4:3'), false)
    assert.equal(parseTimeToMinutes('03:15'), 195)
    assert.equal(parseTimeToMinutes('24:00'), null)
  } finally {
    t.cleanup()
  }
})

test('宿主配置：默认 memoria 路径、models、labels；坏 JSON 大声抛错', () => {
  const t = makeTemp()
  try {
    const home = join(t.dir, 'home')
    const cfg = loadHostConfig(join(t.dir, 'none.json'), home)
    assert.equal(cfg.memoria_path, join(home, '.agents', 'memoria'))
    assert.deepEqual(cfg.models, {})
    writeFileSync(join(t.dir, 'host.json'), JSON.stringify({ memoria_path: '~/.agents/memoria2', models: { organizer: { provider: 'p', model: 'm' } }, labels: { user: '用户', assistant: '搭档' } }))
    const loaded = loadHostConfig(join(t.dir, 'host.json'), home)
    assert.equal(loaded.memoria_path, join(home, '.agents', 'memoria2'))
    assert.equal(loaded.labels.user, '用户')
    assert.equal(loaded.models.organizer.model, 'm')
    assert.equal(expandPath('%USERPROFILE%\\x', 'C:\\Users\\x'), 'C:\\Users\\x\\x')
    writeFileSync(join(t.dir, 'bad.json'), '{oops')
    assert.throws(() => loadHostConfig(join(t.dir, 'bad.json'), home), /不是合法 JSON/)
  } finally {
    t.cleanup()
  }
})

test('状态小账：缺失给空状态；遗留 running 归一为 failed 待重试', () => {
  const t = makeTemp()
  try {
    const a = readState(t.dir)
    assert.equal(a.dirty, true)
    assert.deepEqual(a.state, emptyState())
    const state = emptyState()
    setSessionStatus(state, 's1', 'running', { file: 's1.md' })
    setSessionStatus(state, 's2', 'organized', { file: 's2.md', organized_bytes: 10 })
    writeState(t.dir, state)
    const b = readState(t.dir)
    assert.equal(b.state.sessions.s1.status, 'failed')
    assert.match(b.state.sessions.s1.last_error, /进行中/)
    assert.equal(b.state.sessions.s2.status, 'organized')
    assert.equal(b.dirty, true)
    writeState(t.dir, b.state)
    const c = readState(t.dir)
    assert.equal(c.dirty, false)
  } finally {
    t.cleanup()
  }
})

test('选材：只选被笔记来源标注的会话（主会话与子会话同规则）；已整理跳过；续写变长重新纳入；失败排前；运行中跳过；点名按点名', () => {
  const t = makeMemoria()
  try {
    writeRawSession(t.memoriaDir, 's-new', { start: '2026-12-02 10:00' })
    writeRawSession(t.memoriaDir, 's-old', { start: '2026-12-01 10:00' })
    writeRawSession(t.memoriaDir, 's-failed', { start: '2026-12-03 10:00' })
    writeRawSession(t.memoriaDir, 's-child', { parent: 's-old', start: '2026-12-01 10:05' })
    const emptyFile = join(t.memoriaDir, 'Raw materials', '会话原文', 's-empty.md')
    writeFileSync(emptyFile, '# 会话原文\n\n## 身份卡\n\n- 会话号：s-empty\n- 父会话号：\n\n## 记录\n\n', 'utf8')
    const raws = scanRawSessions(t.memoriaDir)
    assert.equal(raws.length, 5)
    assert.equal(parseIdentityCard(rawSessionTextFixture()).会话号, 'x')
    const state = emptyState()
    const oldBytes = raws.find((r) => r.sessionId === 's-old').bytes
    state.sessions['s-old'] = { status: 'organized', organized_bytes: oldBytes, attempts: 1 }
    state.sessions['s-failed'] = { status: 'failed', attempts: 2 }
    // 没有任何普通笔记标注来源会话 → 自动选材一场都不选（主会话同规则）
    const none = selectPending({ memoriaDir: t.memoriaDir, state, liveRunningIds: new Set(['s-new']) })
    assert.deepEqual(none.selected, [])
    // 普通笔记用 来源会话 标注三场主会话后，才进入自动选材
    mkdirSync(join(t.memoriaDir, 'Memory notes', '主题'), { recursive: true })
    writeFileSync(join(t.memoriaDir, 'Memory notes', '主题', '选材测试.md'), '# 选材测试\n\n来源会话：s-new、s-old、s-failed\n\n正文\n', 'utf8')
    const sel = selectPending({ memoriaDir: t.memoriaDir, state, liveRunningIds: new Set(['s-new']) })
    assert.deepEqual(sel.selected.map((r) => r.sessionId), ['s-failed'])
    assert.deepEqual(sel.skippedRunning, ['s-new.md'])
    // 续写：s-old 原文变长 → 重新纳入
    writeRawSession(t.memoriaDir, 's-old', { start: '2026-12-01 10:00', body: 'hello 后来续写的新内容' })
    const sel2 = selectPending({ memoriaDir: t.memoriaDir, state })
    assert.deepEqual(sel2.selected.map((r) => r.sessionId), ['s-failed', 's-old', 's-new'])
    // 点名：可以点到没有笔记的子会话，也可以点已整理未变的会话（手动点名不受笔记来源限制）
    const sel3 = selectPending({ memoriaDir: t.memoriaDir, state, onlySessions: ['s-child', 's-old.md'] })
    assert.deepEqual(sel3.selected.map((r) => r.sessionId), ['s-child', 's-old'])
    const sel4 = selectPending({ memoriaDir: t.memoriaDir, state, onlySessions: ['no-such'] })
    assert.deepEqual(sel4.missing, ['no-such'])
  } finally {
    t.cleanup()
  }
})

test('有笔记来源的选材：主会话没有笔记不选、有笔记才选；子会话同规则；NOTES.md 不算；Dreaming 角色会话永远跳过', () => {
  const t = makeMemoria()
  try {
    writeRawSession(t.memoriaDir, 's-main', { start: '2026-12-01 10:00' })
    writeRawSession(t.memoriaDir, 's-child', { parent: 's-main', start: '2026-12-01 10:05' })
    writeRawSession(t.memoriaDir, 's-child2', { parent: 's-main', start: '2026-12-01 10:06' })
    // NOTES.md 不算普通笔记：即使写了来源会话也不让任何会话进入选材
    writeFileSync(join(t.memoriaDir, 'Memory notes', 'NOTES.md'), '# 总文件\n\n来源会话：s-main、s-child2\n\n当前目标：测试\n', 'utf8')
    const before = selectPending({ memoriaDir: t.memoriaDir, state: emptyState() })
    assert.deepEqual(before.selected.map((r) => r.sessionId), [])
    // 普通笔记标注来源会话：主会话 s-main 与子会话 s-child 都被纳入（同规则）；没被标注的 s-child2 不选；多场会话号可顿号/逗号分隔
    mkdirSync(join(t.memoriaDir, 'Memory notes', '主题'), { recursive: true })
    writeFileSync(join(t.memoriaDir, 'Memory notes', '主题', 'child-rule.md'), '# 选材规则\n\n来源会话：s-main，s-child，s-extra\n\n正文\n', 'utf8')
    const withNote = selectPending({ memoriaDir: t.memoriaDir, state: emptyState() })
    assert.deepEqual(withNote.selected.map((r) => r.sessionId), ['s-main', 's-child'])
    // Dreaming 自己的角色子代理会话登记后，即使有笔记也永远跳过（防自循环）
    mkdirSync(join(t.memoriaDir, 'Dreaming'), { recursive: true })
    writeFileSync(join(t.memoriaDir, 'Dreaming', 'role-sessions.json'), JSON.stringify([{ sessionId: 's-child', role: 'analyzer' }]), 'utf8')
    const afterRole = selectPending({ memoriaDir: t.memoriaDir, state: emptyState() })
    assert.deepEqual(afterRole.selected.map((r) => r.sessionId), ['s-main'])
  } finally {
    t.cleanup()
  }
})

test('点名选材也跳过仍在运行的会话：点名正在跑的会话只返回跳过、不进入本轮', () => {
  const t = makeMemoria()
  try {
    writeRawSession(t.memoriaDir, 's-run', { start: '2026-12-01 10:00' })
    writeRawSession(t.memoriaDir, 's-idle', { start: '2026-12-01 10:05' })
    const running = new Set(['s-run'])
    const one = selectPending({ memoriaDir: t.memoriaDir, state: emptyState(), liveRunningIds: running, onlySessions: ['s-run'] })
    assert.deepEqual(one.selected, [])
    assert.deepEqual(one.skippedRunning, ['s-run.md'])
    assert.deepEqual(one.missing, [])
    const mixed = selectPending({ memoriaDir: t.memoriaDir, state: emptyState(), liveRunningIds: running, onlySessions: ['s-run', 's-idle'] })
    assert.deepEqual(mixed.selected.map((r) => r.sessionId), ['s-idle'])
    assert.deepEqual(mixed.skippedRunning, ['s-run.md'])
    const unknown = selectPending({ memoriaDir: t.memoriaDir, state: emptyState(), liveRunningIds: running, onlySessions: ['s-nope'] })
    assert.deepEqual(unknown.missing, ['s-nope'])
  } finally {
    t.cleanup()
  }
})

test('证据检索：按笔记关键词从原文分块命中相关片段并限长，不返回整份原文', () => {
  const raw = [
    '# 会话原文', '', '## 身份卡', '', '- 会话号：s-ev', '', '## 记录', '',
    '<!-- ams:seq=1 | type=user/message | time=2026-12-01T02:00:00.000Z -->',
    '### [2026-12-01 10:00] 主人', '', '集成测试需要设置 FOO=1 才能连对环境。', '',
    '<!-- ams:seq=2 | type=tool/result | time=2026-12-01T02:01:00.000Z -->',
    '### [2026-12-01 10:01] 工具结果：pwsh', '', `${'无关日志'.repeat(2000)}FOO-END`, '',
    '<!-- ams:seq=3 | type=assistant/message | time=2026-12-01T02:02:00.000Z -->',
    '### [2026-12-01 10:02] 可可娜', '', '记下：FOO=1 连接规则。', '',
  ].join('\n')
  const notes = '# 规则\n\n来源会话：s-ev\n\n## 规则\n\n集成测试需要设置 FOO=1。\n\n依据：seq=1。\n'
  const blocks = parseRecordBlocks(raw)
  assert.deepEqual(blocks.map((b) => b.seq), [1, 2, 3])
  const ev = extractEvidence(raw, notes, { maxChars: 1200 })
  assert.equal(ev.blocks > 0, true)
  assert.equal(ev.text.includes('FOO=1'), true)
  assert.match(ev.text, /seq=[123]/)
  assert.equal(ev.chars <= 1200, true)
  assert.equal(ev.text.length < raw.length / 2, true)
  const none = extractEvidence(raw, '来源会话：s-ev\n\n完全不存在关键词XYZ\n', { maxChars: 1200 })
  assert.equal(none.text, '')
})

test('analyzer 上下文：按来源会话机械附本场笔记与证据片段，成本按笔记+证据而不是原文全文', () => {
  const t = makeMemoria()
  try {
    const rawFile = writeRawSession(t.memoriaDir, 's-ev', { body: `集成测试需要设置 FOO=1。${'无关内容'.repeat(3000)}` })
    mkdirSync(join(t.memoriaDir, 'Memory notes', '主题'), { recursive: true })
    writeFileSync(join(t.memoriaDir, 'Memory notes', '主题', '规则.md'), '# 规则\n\n来源会话：s-ev\n\n集成测试需要设置 FOO=1。\n', 'utf8')
    const map = noteFilesBySession(t.memoriaDir)
    assert.deepEqual(map.get('s-ev'), ['主题/规则.md'])
    const ctx = prepareAnalyzerContext({ memoriaDir: t.memoriaDir, rec: { sessionId: 's-ev', file: rawFile }, noteFiles: map.get('s-ev') })
    assert.equal(ctx.notes.length, 1)
    assert.equal(ctx.notesText.includes('集成测试需要设置 FOO=1'), true)
    assert.equal(ctx.evidenceText.includes('seq=0'), true)
    assert.equal(ctx.workBytes < 16000, true)
    const rawSize = readFileSync(rawFile).length
    assert.equal(ctx.workBytes < rawSize / 2, true)
    const spec = { provider: 'p', model: 'm', pricing: { input_cny_per_million: 1, output_cny_per_million: 1 } }
    const byWork = estimateRun({ records: [{ bytes: rawSize, workBytes: ctx.workBytes }], models: { analyzer: spec, organizer: spec }, batchSize: 20 })
    const byRaw = estimateRun({ records: [{ bytes: rawSize }], models: { analyzer: spec, organizer: spec }, batchSize: 20 })
    const expectWork = estimateRun({ records: [{ bytes: ctx.workBytes }], models: { analyzer: spec, organizer: spec }, batchSize: 20 })
    assert.equal(byWork.total, expectWork.total)
    assert.equal(byWork.total < byRaw.total, true)
  } finally {
    t.cleanup()
  }
})

test('MEMORY.md 后台自愈：合法时留上一版可用索引；超限/缺失/为空优先恢复上一版；没有上一版才确定性瘦身；绝不抛异常', () => {
  const t = makeMemoria()
  try {
    const good = readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8')
    const first = selfHealMemory(t.memoriaDir)
    assert.equal(first.action, 'backed-up')
    assert.equal(readFileSync(memoryBackupFile(t.memoriaDir), 'utf8'), good)
    // 超限：恢复上一版可用索引
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), Array.from({ length: 201 }, (_, i) => `- 坏行 ${i + 1}`).join('\n'), 'utf8')
    const restored = selfHealMemory(t.memoriaDir)
    assert.equal(restored.action, 'restored-backup')
    assert.equal(readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8'), good)
    assert.equal(readMemory(t.memoriaDir).ok, true)
    // 缺失/为空：恢复上一版
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), '', 'utf8')
    assert.equal(selfHealMemory(t.memoriaDir).action, 'restored-backup')
    assert.equal(readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8'), good)
    rmSync(join(t.memoriaDir, 'MEMORY.md'))
    assert.equal(selfHealMemory(t.memoriaDir).action, 'restored-backup')
    assert.equal(readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8'), good)
    // 没有上一版：超限 → 按上限确定性瘦身后写回并通过校验
    const fresh = makeTemp('ams-memo-slim-')
    try {
      writeFileSync(join(fresh.dir, 'MEMORY.md'), Array.from({ length: 260 }, (_, i) => `- 线索 ${i + 1}`).join('\n'), 'utf8')
      const slimmed = selfHealMemory(fresh.dir)
      assert.equal(slimmed.action, 'slimmed')
      const mem = readMemory(fresh.dir)
      assert.equal(mem.ok, true)
      assert.equal(mem.lines <= MEMORY_MAX_LINES, true)
      assert.equal(mem.bytes <= MEMORY_MAX_BYTES, true)
      // 既缺文件又没有上一版：安静返回 no-backup，不抛异常
      const emptyDir = makeTemp('ams-memo-empty-')
      try {
        assert.equal(selfHealMemory(emptyDir.dir).action, 'no-backup')
        assert.equal(selfHealMemory(join(emptyDir.dir, 'nope')).action, 'no-backup')
      } finally {
        emptyDir.cleanup()
      }
    } finally {
      fresh.cleanup()
    }
  } finally {
    t.cleanup()
  }
})

function rawSessionTextFixture() {
  return '# 会话原文\n\n## 身份卡\n\n- 会话号：x\n- 父会话号：\n\n## 记录\n\n'
}

test('预算预估与费用：单价可配，默认保守价；模型标签稳定', () => {
  const spec = { provider: 'p', model: 'm', pricing: { input_cny_per_million: 2, output_cny_per_million: 8 } }
  assert.deepEqual(normalizePrice(spec), { input: 2, output: 8, cache_read: 0 })
  assert.equal(modelLabel(spec), 'p/m')
  assert.equal(modelLabel(undefined, 'analyzer'), 'analyzer（继承主理会话当前模型）')
  const c = tokensToCost({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, normalizePrice(spec))
  assert.equal(c, 10)
  const rec = estimateAnalyzerRecord(4000, spec)
  assert.equal(rec > 0, true)
  const est = estimateRun({ records: Array.from({ length: 21 }, () => ({ bytes: 4000 })), models: { analyzer: spec, organizer: spec }, batchSize: 20 })
  assert.equal(est.batches.length, 2)
  assert.equal(est.total > 0, true)
  const actual = actualCost({ 'p/m': { inputTokens: 1_000_000, outputTokens: 0 } }, { analyzer: spec })
  assert.equal(actual, 2)
})

function writeWikiPage(memoriaDir, rel, { name = null, description = '说明', body = '正文' } = {}) {
  const slug = rel.replace(/\.md$/, '').split('/').pop()
  const file = join(memoriaDir, 'Memory wiki', rel)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, `---\nname: ${name ?? slug}\ndescription: ${description}\n---\n\n${body}\n`, 'utf8')
  return file
}

test('wiki 机械检查：完整则通过；缺条目、死链、坏 frontmatter、非法存根都能报出；sweepStubs 清存根', () => {
  const t = makeMemoria()
  try {
    assert.equal(lintWiki(t.memoriaDir).ok, true)
    writeWikiPage(t.memoriaDir, 'alpha.md', { body: '见 [[beta]]' })
    writeWikiPage(t.memoriaDir, 'sub/beta.md', { body: '正文' })
    writeFileSync(join(t.memoriaDir, 'Memory wiki', '_index.md'), '# 地图\n\n## 领域\n- [[alpha]] —— 甲\n- [[beta]] —— 乙\n')
    const good = lintWiki(t.memoriaDir)
    assert.equal(good.ok, true, good.problems.join('\n'))
    assert.equal(good.entries, 2)
    // 缺条目 + 死链 + frontmatter 错
    writeWikiPage(t.memoriaDir, 'gamma.md', { name: 'wrong', body: '见 [[ghost]]' })
    const bad = lintWiki(t.memoriaDir)
    assert.equal(bad.ok, false)
    assert.match(bad.problems.join('\n'), /活跃页没有 _index\.md 条目：\[\[gamma\]\]/)
    assert.match(bad.problems.join('\n'), /死链：\[\[ghost\]\]/)
    assert.match(bad.problems.join('\n'), /frontmatter name（wrong）与文件名 slug（gamma）不一致/)
    // 单页超过 100KB 被机械检查报出
    writeWikiPage(t.memoriaDir, 'big.md', { body: 'x'.repeat(100 * 1024 + 1) })
    const big = lintWiki(t.memoriaDir)
    assert.equal(big.ok, false)
    assert.match(big.problems.join('\n'), /文件超过 100KB：big\.md/)
    // 退役存根：行�� MOVED TO，不进索引；sweepStubs 清掉
    writeFileSync(join(t.memoriaDir, 'Memory wiki', 'old.md'), 'MOVED TO [[alpha]]\n', 'utf8')
    const withStub = lintWiki(t.memoriaDir)
    assert.equal(withStub.stubSlugs.includes('old'), true)
    const removed = sweepStubs(t.memoriaDir)
    assert.deepEqual(removed, ['old.md'])
    assert.equal(existsSync(join(t.memoriaDir, 'Memory wiki', 'old.md')), false)
    const parsed = parseFrontmatter('---\nname: alpha\ndescription: "甲页"\n---\n正文')
    assert.equal(parsed.data.name, 'alpha')
    assert.equal(parsed.data.description, '甲页')
  } finally {
    t.cleanup()
  }
})

test('wiki 机械检查补全：slug、重复 frontmatter、索引重复与分组、子索引、100KB 范围、sweepStubs 限库', () => {
  const t = makeMemoria()
  try {
    const wiki = join(t.memoriaDir, 'Memory wiki')
    writeWikiPage(t.memoriaDir, 'alpha.md', { body: '正文' })
    writeWikiPage(t.memoriaDir, 'beta.md', { body: '正文' })
    const indexFile = join(wiki, '_index.md')
    writeFileSync(indexFile, '# 地图\n\n## 领域\n- [[alpha]] —— 甲\n- [[beta]] —— 乙\n', 'utf8')
    assert.equal(lintWiki(t.memoriaDir).ok, true, lintWiki(t.memoriaDir).problems.join('\n'))

    writeWikiPage(t.memoriaDir, 'Bad_Slug.md', { name: 'Bad_Slug', body: '正文' })
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /slug 不合法/)
    writeWikiPage(t.memoriaDir, 'Bad_Slug.md', { name: 'bad-slug', body: '正文' })
    writeFileSync(join(wiki, 'Bad_Slug.md'), '---\nname: Bad_Slug\ndescription: 甲\ndescription: 乙\n---\n\n正文\n', 'utf8')
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /frontmatter 字段重复（description）/)
    writeWikiPage(t.memoriaDir, 'Bad_Slug.md', { name: 'Bad_Slug', body: '---\nname: Bad_Slug\ndescription: 重复块\n---\n' })
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /重复 frontmatter 块/)

    // 索引：重复条目、单行两条、缺分组
    writeFileSync(indexFile, '# 地图\n\n## 领域\n- [[alpha]] —— 甲\n- [[alpha]] —— 甲2\n- [[beta]] —— 乙\n', 'utf8')
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /_index\.md 出现重复条目：\[\[alpha\]\]/)
    writeFileSync(indexFile, '# 地图\n\n## 领域\n- [[alpha]] —— 甲 / [[beta]] —— 乙\n', 'utf8')
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /每个条目应独占一行/)
    writeFileSync(indexFile, '# 地图\n\n- [[alpha]] —— 甲\n- [[beta]] —— 乙\n', 'utf8')
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /缺少按领域分组/)
    writeFileSync(indexFile, '# 地图\n\n## 领域\n- [[alpha]] —— 甲\n- [[beta]] —— 乙\n', 'utf8')

    mkdirSync(join(wiki, 'sub'), { recursive: true })
    writeFileSync(join(wiki, 'sub', '_index.md'), '# 子索引\n', 'utf8')
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /禁止子目录 _index\.md：sub\/_index\.md/)

    mkdirSync(join(wiki, 'lib'), { recursive: true })
    writeFileSync(join(wiki, 'lib', '检索手册.md'), 'x'.repeat(100 * 1024 + 1), 'utf8')
    assert.match(lintWiki(t.memoriaDir).problems.join('\n'), /文件超过 100KB：lib\/检索手册\.md/)

    writeFileSync(join(wiki, 'root-old.md'), 'MOVED TO [[alpha]]\n', 'utf8')
    writeFileSync(join(wiki, 'lib', 'lib-old.md'), 'MOVED TO [[beta]]\n', 'utf8')
    const removed = sweepStubs(t.memoriaDir, { scope: 'lib' })
    assert.deepEqual(removed, ['lib/lib-old.md'])
    assert.equal(existsSync(join(wiki, 'root-old.md')), true)
    assert.equal(existsSync(join(wiki, 'lib', 'lib-old.md')), false)
    assert.throws(() => sweepStubs(t.memoriaDir, { scope: '../outside' }), /越界/)
    assert.deepEqual(sweepStubs(t.memoriaDir), ['root-old.md'])
  } finally {
    t.cleanup()
  }
})

test('notes 机械检查：NOTES.md 存在非空、禁止子索引、退役存根格式与目标合法', () => {
  const t = makeMemoria()
  try {
    const notes = join(t.memoriaDir, 'Memory notes')
    assert.equal(lintNotes(t.memoriaDir).ok, true)
    mkdirSync(join(notes, '主题'), { recursive: true })
    writeFileSync(join(notes, '主题', 'new-rule.md'), '# 新规则\n\n正文\n', 'utf8')
    writeFileSync(join(notes, '主题', 'old-rule.md'), 'MOVED TO Memory notes/主题/new-rule.md\n', 'utf8')
    assert.equal(lintNotes(t.memoriaDir).ok, true, lintNotes(t.memoriaDir).problems.join('\n'))
    writeFileSync(join(notes, '主题', 'old-rule.md'), 'MOVED TO 别的笔记\n', 'utf8')
    assert.match(lintNotes(t.memoriaDir).problems.join('\n'), /退役笔记存根必须只有一行/)
    writeFileSync(join(notes, '主题', 'old-rule.md'), 'MOVED TO Memory notes/主题/missing.md\n', 'utf8')
    assert.match(lintNotes(t.memoriaDir).problems.join('\n'), /指向不存在或仍是存根/)
    writeFileSync(join(notes, '主题', '_index.md'), '# 子索引\n', 'utf8')
    assert.match(lintNotes(t.memoriaDir).problems.join('\n'), /禁止子索引/)
    writeFileSync(join(notes, 'NOTES.md'), '   \n', 'utf8')
    assert.match(lintNotes(t.memoriaDir).problems.join('\n'), /NOTES\.md 为空/)
  } finally {
    t.cleanup()
  }
})

test('git 备份：每次运行前提交跑前状态；无改动不重复提交；历史只增不减', () => {
  const t = makeMemoria()
  try {
    const first = gitBackup(t.memoriaDir, { now: new Date(2026, 11, 30, 3, 0, 0) })
    assert.equal(first.ok, true)
    assert.equal(first.committed, true)
    assert.equal(gitLogCount(t.memoriaDir), 1)
    const second = gitBackup(t.memoriaDir, { now: new Date(2026, 11, 31, 3, 0, 0) })
    assert.equal(second.committed, false)
    assert.equal(gitLogCount(t.memoriaDir), 1)
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), '# 记忆索引\n\n- 新线索\n', 'utf8')
    const third = gitBackup(t.memoriaDir, { now: new Date(2027, 0, 1, 3, 0, 0) })
    assert.equal(third.committed, true)
    assert.equal(gitLogCount(t.memoriaDir), 2)
  } finally {
    t.cleanup()
  }
})

test('报告：同分钟撞名加 -2；字段齐全且不写正文', () => {
  const t = makeMemoria()
  try {
    const data = {
      trigger: 'manual', host: 'dsh', result: '成功', total: 2, success: 2, failed: 0, failures: [],
      organizerDone: true, indexEntries: 3, memoryBefore: { lines: 5, bytes: 100 }, memoryAfter: { lines: 4, bytes: 90 },
      slimmed: true, changes: ['合并重复页 a'], estimatedCost: 0.12, actualCost: 0.08,
      usageByModel: { 'p/m': { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } },
      models: { analyzer: 'p/m', organizer: 'p/m' }, notes: '无待办。',
    }
    const now = new Date(2026, 11, 30, 14, 5, 0)
    const a = writeReport(t.memoriaDir, data, now)
    const b = writeReport(t.memoriaDir, data, now)
    assert.match(a.file, /2026-12-30_1405-manual\.md$/)
    assert.match(b.file, /2026-12-30_1405-manual-2\.md$/)
    const text = readFileSync(a.file, 'utf8')
    for (const expected of ['触发：手动', '主理宿主：dsh', '结果：成功', '待整理：2 份；成功：2 份；失败：0 份', 'organizer 完成：是', '_index.md` 条目数：3', 'MEMORY.md', '本轮触发瘦身：是', 'changes 摘要', '费用：', '各模型 token 用量', '后续：无待办。']) {
      assert.equal(text.includes(expected), true, `报告缺少字段：${expected}`)
    }
    assert.equal(renderReport({ ...data, trigger: 'nightly', result: '失败', failures: [{ file: 's1.md', reason: '坏了', retry: true }] }).includes('次夜同批重试'), true)
    assert.match(text, /本轮所用模型：.*lead=/)
    const withLead = renderReport({ ...data, leadReport: { inputs_expected: 2, inputs_processed: 2, failures: [], organized: true, index_entries: 3, changes: ['合并 a'] } })
    assert.match(withLead, /lead 汇报：期望 2 份，处理 2 份，失败 0 份/)
    assert.match(renderReport({ ...data, leadReportError: 'lead 汇报失败：超时' }), /lead 汇报：未完成（lead 汇报失败：超时）/)
  } finally {
    t.cleanup()
  }
})

test('Dreaming 辅助：模板填充、 organizer JSON 解析、每晚窗口不补跑', () => {
  assert.equal(fillTemplate('A {{X}} B {{X}}', { X: '中' }), 'A 中 B 中')
  assert.deepEqual(parseOrganizerJson('分析完毕\n{"index_entries": 2, "changes": ["修复"]}'), { index_entries: 2, changes: ['修复'] })
  assert.equal(parseOrganizerJson('no json'), null)
  assert.equal(outputText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb')
  const at0300 = (h, m) => new Date(2026, 11, 30, h, m, 0)
  assert.equal(isNightlyDue(at0300(3, 0), '03:00', null), true)
  assert.equal(isNightlyDue(at0300(3, 0), '03:00', '2026-12-30'), false)
  assert.equal(isNightlyDue(at0300(3, 9), '03:00', null), true)
  assert.equal(isNightlyDue(at0300(3, 10), '03:00', null), false) // 错过窗口不补跑
  assert.equal(isNightlyDue(at0300(2, 59), '03:00', null), false)
  assert.equal(isNightlyDue(at0300(9, 0), '03:00', null), false)
  assert.equal(isNightlyDue(at0300(3, 0), 'bad', null), false)
})
