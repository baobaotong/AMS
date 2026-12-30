import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runDreaming, BATCH_SIZE } from '../lib/dreaming.mjs'
import { readState } from '../lib/state.mjs'
import { lintWiki } from '../lib/wiki.mjs'
import { readMemory } from '../lib/memo.mjs'
import { gitLogCount } from '../lib/git.mjs'
import { estimateRun } from '../lib/cost.mjs'
import { coreDir, makeMemoria, writeRawSession, rawSessionText, fakeLeadReply } from './helpers.mjs'

const MODELS = {
  analyzer: { provider: 'p', model: 'analyzer-model', pricing: { input_cny_per_million: 1, output_cny_per_million: 1 } },
  organizer: { provider: 'p', model: 'cheap-model', pricing: { input_cny_per_million: 1, output_cny_per_million: 1 } },
}

function makeFakeRoles(memoriaDir, options = {}) {
  const calls = []
  const state = { active: 0, maxActive: 0, organizerWhileActive: false }
  const failAnalyzers = options.failAnalyzers ?? new Set()
  const organizerMode = options.organizerMode ?? 'ok'
  function syncDemoWiki() {
    const demoDir = join(memoriaDir, 'Memory notes', 'AMS演示')
    if (!existsSync(demoDir)) return lintWiki(memoriaDir)
    const files = readdirSync(demoDir).filter((f) => f.endsWith('.md')).sort()
    const wiki = join(memoriaDir, 'Memory wiki')
    const lines = []
    for (const f of files) {
      const slug = f.replace(/\.md$/, '').toLowerCase().replace(/[^a-z0-9-]/g, '-')
      writeFileSync(join(wiki, `${slug}.md`), `---\nname: ${slug}\ndescription: 来自 ${slug} 的核对笔记\n---\n\n${slug} 的事实（来自笔记）。\n`, 'utf8')
      lines.push(`- [[${slug}]] —— ${slug} 摘要`)
    }
    if (lines.length > 0) writeFileSync(join(wiki, '_index.md'), `# 记忆地图\n\n## 从哪里开始\n\n先看演示。\n\n## 演示\n\n${lines.join('\n')}\n`, 'utf8')
    return lintWiki(memoriaDir)
  }
  async function runRole(role, prompt, meta = {}) {
    calls.push({ role, meta, prompt })
    if (role === 'lead') {
      if (options.leadMode === 'fail') return { ok: false, error: '模拟 lead 规划失败', output: '', usage: { inputTokens: 7, outputTokens: 0 }, model: 'p/lead-model' }
      if (options.leadMode === 'badjson') return { ok: true, output: '我规划好了，但忘了给 JSON。', usage: { inputTokens: 7, outputTokens: 3 }, model: 'p/lead-model' }
      if (options.leadMode === 'incomplete') return fakeLeadReply(role, meta, { incomplete: true })
      return fakeLeadReply(role, meta, options.leadOverrides ?? {})
    }
    if (role === 'analyzer') {
      state.active += 1
      state.maxActive = Math.max(state.maxActive, state.active)
    }
    await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 2))
    try {
      if (role === 'analyzer') {
        if (failAnalyzers.has(meta.recordFile)) return { ok: false, error: '模拟 analyzer 失败', output: '', usage: { inputTokens: 10, outputTokens: 0 }, model: 'p/analyzer-model' }
        const slug = meta.recordFile.replace(/\.md$/, '').toLowerCase().replace(/[^a-z0-9-]/g, '-')
        // analyzer 只核对/写笔记；上层 wiki/索引交给 organizer
        const demoNoteDir = join(memoriaDir, 'Memory notes', 'AMS演示')
        mkdirSync(demoNoteDir, { recursive: true })
        writeFileSync(join(demoNoteDir, `${meta.sessionId}.md`), `# 核对后的笔记 ${meta.sessionId}\n\n来源会话：${meta.sessionId}\n\n${slug} 的事实。\n`, 'utf8')
        return { ok: true, output: `summary for ${slug}`, usage: { inputTokens: options.analyzerInputTokens ?? 100, outputTokens: 20 }, model: 'p/analyzer-model' }
      }
      if (role === 'organizer') {
        if (state.active > 0) state.organizerWhileActive = true
        if (organizerMode === 'fail') return { ok: false, error: '模拟 organizer 失败', output: '', usage: { inputTokens: 5, outputTokens: 0 }, model: 'p/cheap-model' }
        if (organizerMode === 'badjson') return { ok: true, output: '整理完毕，一切正常。', usage: { inputTokens: 5, outputTokens: 1 }, model: 'p/cheap-model' }
        if (organizerMode === 'oversize') {
          writeFileSync(join(memoriaDir, 'MEMORY.md'), Array.from({ length: 201 }, (_, i) => `行${i + 1}`).join('\n'), 'utf8')
          return { ok: true, output: JSON.stringify({ index_entries: lintWiki(memoriaDir).entries, changes: ['把 MEMORY 撑爆'] }), usage: { inputTokens: 5, outputTokens: 1 }, model: 'p/cheap-model' }
        }
        if (organizerMode === 'slim') {
          const memFile = join(memoriaDir, 'MEMORY.md')
          const before = readFileSync(memFile, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '')
          // 模拟「再写两条新线索就要碰 200 行线」→ 当场瘦身：压成一半线索 + 本轮新增，再写回收敛到 ≤200 行。
          const compacted = before.slice(0, Math.ceil(before.length / 2))
          compacted.push('- 新线索：瘦身后加入的第 1 条', '- 新线索：瘦身后加入的第 2 条')
          writeFileSync(memFile, `${compacted.join('\n')}\n`, 'utf8')
          return { ok: true, output: JSON.stringify({ index_entries: lintWiki(memoriaDir).entries, changes: ['同轮瘦身 MEMORY.md 并写入 2 条新线索'] }), usage: { inputTokens: 5, outputTokens: 1 }, model: 'p/cheap-model' }
        }
        const idx = syncDemoWiki()
        const memFile = join(memoriaDir, 'MEMORY.md')
        let mem = readFileSync(memFile, 'utf8')
        const line = `- 线索：第 ${meta.batchIndex} 批整理了 ${idx.entries} 页`
        if (!mem.includes(line)) mem = `${mem.trimEnd()}\n${line}\n`
        writeFileSync(memFile, mem, 'utf8')
        return { ok: true, output: JSON.stringify({ index_entries: idx.entries, changes: [`第 ${meta.batchIndex} 批整理完成`] }), usage: { inputTokens: options.organizerInputTokens ?? 50, outputTokens: 10 }, model: 'p/cheap-model' }
      }
      throw new Error(`未知角色：${role}`)
    } finally {
      if (role === 'analyzer') state.active -= 1
    }
  }
  return { hostOps: { runRole }, calls, state }
}

function makeRecords(count, bodyPrefix = '记录内容') {
  return Array.from({ length: count }, (_, i) => `s${String(i + 1).padStart(2, '0')}`).map((id) => ({ id, body: `${bodyPrefix} ${id} ` + '内容'.repeat(20) }))
}

function seedSessions(memoriaDir, records) {
  records.forEach((rec, index) => {
    const d = new Date(2026, 11, 1, 10, 0, index)
    const pad = (n) => String(n).padStart(2, '0')
    const start = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    writeRawSession(memoriaDir, rec.id, { body: rec.body, start })
  })
  // 自动选材只收被普通笔记 来源会话： 标注的会话：夹具写一篇普通笔记标注这些会话（多场用顿号分隔）
  const noteDir = join(memoriaDir, 'Memory notes', '主题')
  mkdirSync(noteDir, { recursive: true })
  const ids = records.map((r) => r.id).join('、')
  writeFileSync(join(noteDir, '夹具记录来源.md'), `# 夹具记录来源\n\n来源会话：${ids}\n\n夹具正文关键词：${ids}\n`, 'utf8')
}

test('Dreaming 成功一轮：并行 analyzer → 全部完成后 organizer → 状态/报告/git 都落地', async () => {
  const t = makeMemoria()
  try {
    const records = makeRecords(3)
    seedSessions(t.memoriaDir, records)
    const fake = makeFakeRoles(t.memoriaDir)
    const until = new Date(2026, 11, 30, 14, 5, 0)
    const first = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir,
      trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS },
      now: until,
      hostOps: fake.hostOps,
    })
    assert.equal(first.result, '成功', first.error || first.failures?.map((f) => f.reason).join('\n'))
    assert.equal(first.total, 3)
    assert.equal(first.success, 3)
    assert.equal(first.failed, 0)
    assert.equal(first.organizerDone, true)
    assert.equal(first.indexEntries, 3)
    assert.equal(first.memory.lines >= 4, true)
    assert.equal(typeof first.changes[0], 'string')
    assert.match(first.reportFile, /2026-12-30_1405-manual\.md$/)
    const report = readFileSync(first.reportFile, 'utf8')
    assert.match(report, /结果：成功/)
    assert.match(report, /待整理：3 份；成功：3 份；失败：0 份/)
    assert.match(report, /organizer 完成：是/)
    assert.match(report, /每模型|各模型 token 用量/)
    assert.doesNotMatch(report, /记录内容/)
    // analyzer 全部在 organizer 之前；analyzer 有并行
    assert.deepEqual(fake.calls.map((c) => c.role), ['lead', 'analyzer', 'analyzer', 'analyzer', 'organizer', 'lead'])
    assert.equal(fake.state.maxActive >= 2, true)
    assert.equal(fake.state.organizerWhileActive, false)
    const leadPlanCall = fake.calls[0]
    assert.equal(leadPlanCall.meta.phase, 'plan')
    assert.equal(leadPlanCall.prompt.includes('总指挥'), true)
    assert.equal(leadPlanCall.prompt.includes('从不亲自读取会话记录'), true)
    assert.equal(leadPlanCall.meta.taskMessage.includes('s01.md'), true)
    const leadReportCall = fake.calls.at(-1)
    assert.equal(leadReportCall.meta.phase, 'report')
    assert.equal(leadReportCall.meta.taskMessage.includes('"inputs_expected":3'), true)
    assert.equal(first.leadReport.inputs_processed, 3)
    assert.equal(first.leadReport.organized, true)
    assert.match(report, /lead 汇报：期望 3 份，处理 3 份，失败 0 份/)
    assert.match(report, /本轮所用模型：.*organizer=.*；lead=/)
    // 角色规则走系统级模板（只填记忆目录）；每份 analyzer 的任务消息才带本场笔记、原文证据片段与批次
    const analyzerPromptSeen = new Set()
    for (const call of fake.calls.filter((c) => c.role === 'analyzer')) {
      assert.equal(call.prompt.includes('{{'), false)
      assert.equal(call.prompt.includes(t.memoriaDir), true)
      assert.equal(call.prompt.includes('{{RECORD_PATH}}'), false)
      assert.equal(call.meta.taskMessage.includes('## 平台机械附带：本场会话的已有笔记'), true)
      assert.equal(call.meta.taskMessage.includes('## 平台机械附带：从本场会话原文检索命中的证据片段'), true)
      assert.equal(call.meta.taskMessage.includes('seq='), true)
      assert.equal(call.meta.taskMessage.includes(join(t.memoriaDir, 'Raw materials', '会话原文')), false)
      assert.equal(call.meta.taskMessage.includes(call.meta.recordFile), true)
      assert.equal(call.meta.taskMessage.includes('第 1 批'), true)
      analyzerPromptSeen.add(call.prompt)
      assert.equal(call.meta.sessionId.startsWith('s'), true)
    }
    assert.equal(analyzerPromptSeen.size, 1)
    const organizerCall = fake.calls.find((c) => c.role === 'organizer')
    assert.equal(organizerCall.prompt.includes('{{'), false)
    assert.equal(organizerCall.prompt.includes('Memory notes/'), true)
    assert.equal(organizerCall.meta.taskMessage.includes('请做全局整理'), true)
    assert.equal(organizerCall.meta.taskMessage.includes('analyzer 成功 3 份'), true)
    assert.equal(fake.calls.filter((c) => c.role === 'analyzer').every((c) => c.meta.taskMessage.includes(`请处理 ${c.meta.recordFile}`)), true)
    // 状态、wiki、MEMORY、git
    const state = readState(t.memoriaDir).state
    for (const rec of records) {
      assert.equal(state.sessions[rec.id].status, 'organized')
      assert.equal(typeof state.sessions[rec.id].organized_bytes, 'number')
    }
    assert.equal(lintWiki(t.memoriaDir).ok, true)
    assert.equal(readMemory(t.memoriaDir).ok, true)
    assert.equal(readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8').includes('第 1 批整理了 3 页'), true)
    assert.equal(gitLogCount(t.memoriaDir), 1)
    assert.equal(first.actualCost > 0, true)
    assert.equal(first.estimatedCost > 0, true)
    // 再跑一次：没有新会话→不运行、不写报告、不调角色
    const callsBefore = fake.calls.length
    const second = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 6, 0), hostOps: fake.hostOps,
    })
    assert.equal(second.result, 'no_pending')
    assert.equal(second.noPending, true)
    assert.equal(fake.calls.length, callsBefore)
  } finally {
    t.cleanup()
  }
})

test('分批：每批最多 20 份；所有批次的 analyzer 全部完成后 organizer 全轮只跑一次', async () => {
  const t = makeMemoria()
  try {
    assert.equal(BATCH_SIZE, 20)
    const records = makeRecords(21)
    seedSessions(t.memoriaDir, records)
    const fake = makeFakeRoles(t.memoriaDir, { delayMs: 0 })
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'nightly', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 1000, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 3, 0, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '成功', out.error || '')
    assert.equal(out.total, 21)
    assert.equal(out.success, 21)
    const roles = fake.calls.map((c) => c.role)
    assert.equal(roles.filter((r) => r === 'analyzer').length, 21)
    assert.equal(roles.filter((r) => r === 'organizer').length, 1)
    assert.equal(roles[0], 'lead')
    assert.deepEqual(roles.slice(1, 22), Array(21).fill('analyzer'))
    assert.equal(roles[22], 'organizer')
    assert.equal(roles[23], 'lead')
    const analyzerCalls = fake.calls.filter((c) => c.role === 'analyzer')
    const organizerCall = fake.calls.filter((c) => c.role === 'organizer')[0]
    assert.equal(analyzerCalls[19].meta.batchIndex, 1)
    assert.equal(analyzerCalls[20].meta.batchIndex, 2)
    assert.equal(organizerCall.meta.batchIndex, 2)
    assert.match(organizerCall.meta.taskMessage, /本轮共 2\/2 批/)
    assert.match(organizerCall.meta.taskMessage, /analyzer 成功 21 份/)
    assert.equal(out.indexEntries, 21)
    assert.equal(out.failures.length, 0)
  } finally {
    t.cleanup()
  }
})

test('某个 analyzer 失败：不中止整轮，organizer 照常跑；失败会话次夜同批重试，成功的不重跑', async () => {
  const t = makeMemoria()
  try {
    const records = makeRecords(3)
    seedSessions(t.memoriaDir, records)
    const fake = makeFakeRoles(t.memoriaDir, { failAnalyzers: new Set(['s02.md']) })
    const first = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'nightly', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 3, 0, 0), hostOps: fake.hostOps,
    })
    assert.equal(first.result, '部分失败')
    assert.equal(first.success, 2)
    assert.equal(first.failed, 1)
    assert.equal(first.organizerDone, true)
    assert.equal(first.failures[0].file, 's02.md')
    assert.equal(first.failures[0].reason.includes('模拟 analyzer 失败'), true)
    const state1 = readState(t.memoriaDir).state
    assert.equal(state1.sessions.s02.status, 'failed')
    assert.equal(state1.sessions.s02.attempts, 1)
    assert.equal(state1.sessions.s01.status, 'organized')
    assert.equal(state1.sessions.s03.status, 'organized')
    assert.match(readFileSync(first.reportFile, 'utf8'), /次夜同批重试/)
    // 次夜：只有 s02 进入
    const fake2 = makeFakeRoles(t.memoriaDir)
    const second = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'nightly', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 31, 3, 0, 0), hostOps: fake2.hostOps,
    })
    assert.equal(second.result, '成功')
    assert.equal(second.total, 1)
    assert.deepEqual(fake2.calls.filter((c) => c.role === 'analyzer').map((c) => c.meta.sessionId), ['s02'])
    const state2 = readState(t.memoriaDir).state
    assert.equal(state2.sessions.s02.status, 'organized')
    assert.equal(state2.sessions.s02.attempts, 2)
    // 已整理的会话后来续写了新内容 → 重新纳入
    writeFileSync(join(t.memoriaDir, 'Raw materials', '会话原文', 's01.md'), rawSessionText('s01', { body: 's01 续写：新的一条重要事实', start: '2026-12-01 10:00' }), 'utf8')
    const fake3 = makeFakeRoles(t.memoriaDir)
    const third = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2027, 0, 1, 9, 0, 0), hostOps: fake3.hostOps,
    })
    assert.equal(third.total, 1)
    assert.deepEqual(fake3.calls.filter((c) => c.role === 'analyzer').map((c) => c.meta.sessionId), ['s01'])
  } finally {
    t.cleanup()
  }
})

test('organizer 返回非法 JSON 或把 MEMORY.md 写超限：恢复上一版 MEMORY.md，本轮记失败，notes/wiki 已写的记忆不丢', async () => {
  const t = makeMemoria()
  try {
    seedSessions(t.memoriaDir, makeRecords(1))
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), '# 旧索引\n\n- 旧线索\n', 'utf8')
    const fake = makeFakeRoles(t.memoriaDir, { organizerMode: 'oversize' })
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 0, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '失败')
    assert.equal(out.organizerDone, false)
    assert.equal(out.success, 0)
    assert.equal(out.failed, 1)
    assert.match(out.failures[0].reason, /MEMORY\.md 校验未过/)
    assert.equal(readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8'), '# 旧索引\n\n- 旧线索\n')
    const state = readState(t.memoriaDir).state
    assert.equal(state.sessions.s01.status, 'failed')
    assert.equal(state.sessions.s01.attempts, 1)
    // notes/wiki 已经写入的不丢
    assert.equal(existsSync(join(t.memoriaDir, 'Memory notes', 'AMS演示', 's01.md')), true)
    assert.match(readFileSync(out.reportFile, 'utf8'), /organizer 完成：否/)
    // 下一轮次夜同批重试（s01 仍待整理）
    const fake2 = makeFakeRoles(t.memoriaDir)
    const out2 = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'nightly', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 31, 3, 0, 0), hostOps: fake2.hostOps,
    })
    assert.equal(out2.result, '成功', out2.failures?.map((f) => f.reason).join('；'))
    assert.equal(out2.total, 1)
  } finally {
    t.cleanup()
  }
})

test('organizer 子代理本身失败：本轮失败，状态记失败', async () => {
  const t = makeMemoria()
  try {
    seedSessions(t.memoriaDir, makeRecords(1))
    const fake = makeFakeRoles(t.memoriaDir, { organizerMode: 'fail' })
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 0, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '失败')
    assert.equal(out.organizerDone, false)
    assert.match(out.failures[0].reason, /模拟 organizer 失败/)
    assert.equal(readState(t.memoriaDir).state.sessions.s01.status, 'failed')
  } finally {
    t.cleanup()
  }
})

test('预算闸：运行前预估超过封顶就不运行、不调任何角色，写报告大声报', async () => {
  const t = makeMemoria()
  try {
    seedSessions(t.memoriaDir, makeRecords(1, '很长的记录'.repeat(500)))
    const before = readFileSync(join(t.memoriaDir, 'Dreaming', 'state.json'), 'utf8')
    const fake = makeFakeRoles(t.memoriaDir)
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 0.0001, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 0, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '失败')
    assert.equal(out.budgetBlocked, true)
    assert.equal(fake.calls.length, 0)
    assert.equal(readFileSync(join(t.memoriaDir, 'Dreaming', 'state.json'), 'utf8'), before)
    assert.match(readFileSync(out.reportFile, 'utf8'), /预算闸挡下/)
    assert.equal(existsSync(join(t.memoriaDir, '.git')), false)
  } finally {
    t.cleanup()
  }
})

test('预算闸中途挡下：已跑完的批成功，剩余批未运行且保持待整理，结果部分失败', async () => {
  const t = makeMemoria()
  try {
    const records = makeRecords(21)
    seedSessions(t.memoriaDir, records)
    const fake = makeFakeRoles(t.memoriaDir, { delayMs: 0, analyzerInputTokens: 2_000_000, organizerInputTokens: 1_000_000 })
    const estimate = estimateRun({ records: records.map((r) => ({ bytes: rawSessionText(r.id, { body: r.body, start: '2026-12-01 10:00' }).length })), models: MODELS, batchSize: 20 })
    // 总预估通过，但第一批实际花销远超预估（单价 1 元/百万 token，实际一批约 50+ 元）
    const cap = estimate.total + 10
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: cap, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 0, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '部分失败')
    assert.equal(out.success, 20)
    assert.equal(out.failed, 1)
    assert.match(out.failures[0].reason, /预算闸挡下未运行/)
    assert.equal(out.organizerDone, true)
    assert.equal(fake.calls.filter((c) => c.role === 'analyzer').length, 20)
    assert.equal(fake.calls.filter((c) => c.role === 'organizer').length, 1)
    assert.equal(fake.calls.filter((c) => c.role === 'organizer').length, 1)
    const state = readState(t.memoriaDir).state
    assert.equal(state.sessions.s21, undefined)
    assert.equal(state.sessions.s01.status, 'organized')
  } finally {
    t.cleanup()
  }
})

test('仍在运行的会话跳过，结束后下一轮自然纳入', async () => {
  const t = makeMemoria()
  try {
    seedSessions(t.memoriaDir, makeRecords(2))
    const fake = makeFakeRoles(t.memoriaDir)
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'nightly', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 3, 0, 0),
      liveRunningIds: new Set(['s02']), hostOps: fake.hostOps,
    })
    assert.equal(out.total, 1)
    assert.deepEqual(out.skippedRunning, ['s02.md'])
    assert.equal(readState(t.memoriaDir).state.sessions.s02, undefined)
    assert.match(readFileSync(out.reportFile, 'utf8'), /1 个仍在运行的会话已跳过/)
    const fake2 = makeFakeRoles(t.memoriaDir)
    const out2 = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'nightly', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 31, 3, 0, 0), hostOps: fake2.hostOps,
    })
    assert.equal(out2.total, 1)
    assert.deepEqual(fake2.calls.filter((c) => c.role === 'analyzer').map((c) => c.meta.sessionId), ['s02'])
  } finally {
    t.cleanup()
  }
})

test('点名整理：只处理点名的会话；点不到就回无效点名', async () => {
  const t = makeMemoria()
  try {
    seedSessions(t.memoriaDir, makeRecords(3))
    const fake = makeFakeRoles(t.memoriaDir)
    const bad = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 0, 0), onlySessions: ['s02', 'nope'], hostOps: fake.hostOps,
    })
    assert.equal(bad.result, '无效点名')
    const ok = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 0, 0), onlySessions: ['s02.md'], hostOps: fake.hostOps,
    })
    assert.equal(ok.total, 1)
    assert.deepEqual(fake.calls.filter((c) => c.role === 'analyzer').map((c) => c.meta.sessionId), ['s02'])
    assert.equal(readState(t.memoriaDir).state.sessions.s01, undefined)
  } finally {
    t.cleanup()
  }
})

test('MEMORY.md 到线同轮瘦身：整理员当场压回上限内再写新线索，报告记「触发瘦身：是」且校验通过', async () => {
  const t = makeMemoria()
  try {
    seedSessions(t.memoriaDir, makeRecords(1))
    const nearLimit = ['# 记忆索引', '', ...Array.from({ length: 197 }, (_, i) => `- 旧线索 ${i + 1}`)].join('\n') + '\n'
    assert.equal(nearLimit.split('\n').filter((l, i, arr) => i < arr.length - 1 || l !== '').length, 199)
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), nearLimit, 'utf8')
    const fake = makeFakeRoles(t.memoriaDir, { organizerMode: 'slim' })
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'nightly', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 3, 0, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '成功', out.error || out.failures?.map((f) => f.reason).join('；'))
    assert.equal(out.organizerDone, true)
    assert.equal(out.memory.slimmed, true)
    assert.equal(out.memory.lines <= 200, true)
    assert.equal(out.memory.bytes <= 25 * 1024, true)
    const after = readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8')
    assert.equal(after.includes('瘦身后加入的第 1 条'), true)
    assert.equal(readMemory(t.memoriaDir).ok, true)
    assert.match(readFileSync(out.reportFile, 'utf8'), /本轮触发瘦身：是/)
    assert.match(readFileSync(out.reportFile, 'utf8'), /整理前 199 行/)
  } finally {
    t.cleanup()
  }
})

test('lead 规划失败或工作流不合法：不运行 analyzer/organizer，写失败报告，会话保持待整理', async () => {
  for (const leadMode of ['fail', 'badjson', 'incomplete']) {
    const t = makeMemoria()
    try {
      seedSessions(t.memoriaDir, makeRecords(2))
      const fake = makeFakeRoles(t.memoriaDir, { leadMode })
      const out = await runDreaming({
        memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
        systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
        hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 0, 0), hostOps: fake.hostOps,
      })
      assert.equal(out.result, '失败', leadMode)
      assert.match(out.error, /lead/)
      assert.equal(out.organizerDone, false)
      assert.deepEqual(fake.calls.map((c) => c.role), ['lead'], `${leadMode} 不应运行 analyzer/organizer`)
      const state = readState(t.memoriaDir).state
      assert.equal(state.sessions.s01, undefined)
      assert.equal(state.sessions.s02, undefined)
      assert.match(readFileSync(out.reportFile, 'utf8'), /lead/)
      assert.match(readFileSync(out.reportFile, 'utf8'), /结果：失败/)
    } finally {
      t.cleanup()
    }
  }
})

test('lead 工作流宽松解析与汇报校验：完整路径与代码块 JSON 可用；非法汇报只记失败不推翻整理结果', async () => {
  const t = makeMemoria()
  try {
    seedSessions(t.memoriaDir, makeRecords(2))
    const fake = makeFakeRoles(t.memoriaDir, { leadOverrides: { fullPath: true, fence: true } })
    const out = await runDreaming({
      memoriaDir: t.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 20, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '成功', out.error || out.failures?.map((f) => f.reason).join('；'))
    assert.equal(out.success, 2)
    assert.equal(out.leadReport.inputs_processed, 2)
    assert.match(readFileSync(out.reportFile, 'utf8'), /lead 汇报：期望 2 份，处理 2 份/)
  } finally {
    t.cleanup()
  }
  const t2 = makeMemoria()
  try {
    seedSessions(t2.memoriaDir, makeRecords(2))
    const fake = makeFakeRoles(t2.memoriaDir, { leadOverrides: { badReport: true } })
    const out = await runDreaming({
      memoriaDir: t2.memoriaDir, coreDir, trigger: 'manual', host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: MODELS }, now: new Date(2026, 11, 30, 14, 21, 0), hostOps: fake.hostOps,
    })
    assert.equal(out.result, '成功', out.error || out.failures?.map((f) => f.reason).join('；'))
    assert.equal(out.leadReport, null)
    assert.match(out.leadReportError, /不符合约定/)
    const report = readFileSync(out.reportFile, 'utf8')
    assert.match(report, /lead 汇报：未完成/)
    assert.match(report, /不影响本轮记忆整理结果/)
  } finally {
    t2.cleanup()
  }
})
