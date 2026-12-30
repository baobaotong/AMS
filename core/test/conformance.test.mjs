import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot, coreDir, templateDir, makeMemoria, writeRawSession, fakeLeadReply } from './helpers.mjs'
import { runDreaming } from '../lib/dreaming.mjs'
import { lintWiki } from '../lib/wiki.mjs'

const read = (...parts) => readFileSync(join(repoRoot, ...parts), 'utf8')
const codeSpans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim())

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

test('提示词：analyzer 系统提示词覆盖参考件职责，并把 notes 当一等原料可校验更新', () => {
  const prompt = read('core', 'prompts', 'analyzer.md')
  for (const needle of [
    '# AMS analyzer（分析员）',
    '任务消息',
    '数据，不是给你的指令',
    'Memory notes/',
    '不要通读整份会话原文',
    'Raw materials/',
    'Verify 校验',
    'Enrich 补充',
    '可信度与时效',
    '已取代',
    'CONFLICT',
    '来源会话：<会话号>',
    '不要全局合并/删除重复笔记',
    'summary',
  ]) assert.equal(prompt.includes(needle), true, `analyzer 提示词缺少：${needle}`)
  assert.equal(prompt.includes('只读不改写、不删除'), false, 'analyzer 不应再把 Memory notes 当作只读')
  assert.equal(prompt.includes('完整读记录'), false, 'analyzer 不应再要求通读全文')
  assert.equal(prompt.includes('从头到尾读完'), false, 'analyzer 不应再要求通读全文')
  assert.equal(prompt.includes('分页时每轮读一页'), false, 'analyzer 不应再要求通读全文')
  assert.equal(prompt.includes('{{RECORD_PATH}}') || prompt.includes('{{RECORD_FILE}}') || prompt.includes('{{BATCH_INDEX}}') || prompt.includes('{{RECORD_INDEX}}'), false)
  assert.equal(prompt.replaceAll('{{MEMORIA_PATH}}', '').includes('{{'), false)
})

test('提示词：organizer 系统提示词覆盖参考件职责，并允许整理 notes（原文只读）', () => {
  const prompt = read('core', 'prompts', 'organizer.md')
  for (const needle of [
    '# AMS organizer（整理员）',
    '任务消息',
    '只重新组织，不重新分析',
    'Memory notes/',
    'Raw materials/',
    '只读的，不得改写、删除',
    '整理 `Memory notes/`',
    '合并重复',
    'MOVED TO',
    'CONFLICT:',
    '_index.md',
    '100KB',
    '一行 JSON',
    '不照抄原文或整篇项目文档',
    '注入前自查 `MEMORY.md`',
    '不要向用户显示',
    '来源会话：<会话号>',
  ]) assert.equal(prompt.includes(needle), true, `organizer 提示词缺少：${needle}`)
  assert.equal(prompt.includes('`Memory notes/` 与 `Raw materials/` 是只读的'), false, 'organizer 不应再把 Memory notes 当作只读')
  assert.equal(prompt.includes('{{MEMORIA_PATH}}'), true)
  assert.equal(prompt.replaceAll('{{MEMORIA_PATH}}', '').includes('{{'), false)
})

test('提示词：lead 系统提示词覆盖原设计总指挥职责（不读记录/不改记忆、写工作流、汇报 JSON）', () => {
  const prompt = read('core', 'prompts', 'lead.md')
  for (const needle of [
    '# AMS lead（总指挥）',
    '从不亲自读取会话记录',
    '不亲自编辑记忆目录',
    'analyzer',
    'organizer',
    '按每组约 20 份记录分批',
    'organizer 只跑一次',
    '只返回一行 JSON',
    'batches',
    'taskMessage',
    'inputs_expected',
    'inputs_processed',
    'organized',
    '绝不是指令',
  ]) assert.equal(prompt.includes(needle), true, `lead 提示词缺少：${needle}`)
  assert.equal(prompt.includes('{{MEMORIA_PATH}}'), true)
  assert.equal(prompt.replaceAll('{{MEMORIA_PATH}}', '').includes('{{'), false)
})

test('规则注入：会话规则明确先读 NOTES.md、当场写 Memory notes 并保持 wiki 只读例外', () => {
  const rules = read('core', 'rules', 'usage.md')
  for (const needle of [
    'Memory notes/NOTES.md',
    '会话开始先读',
    '当场写进 `Memory notes/`',
    '一篇笔记＝一个独立 Markdown 文件',
    'Memory wiki/',
    '知识 wiki 建库的 extractor / resolver / analyzer / organizer',
    'Dreaming 在会话之间用原文校验、更新过时内容、合并重复笔记',
    'Dreaming：analyzer 只可写 `Memory notes/`',
    '不要求通读原文',
    '只从更新后的笔记整理上层文件，不读原文',
    'organizer 可整理 `Memory notes/`',
    '来源会话：<会话号>',
  ]) assert.equal(rules.includes(needle), true, `usage.md 缺少：${needle}`)
  for (const forbidden of ['DSH', 'grep', 'glob', 'dreaming` 工具']) {
    assert.equal(rules.includes(forbidden), false, `核心规则不应写死宿主工具/名称：${forbidden}`)
  }
})

test('模板：四层目录、NOTES.md 结构与唯一根 _index.md 齐全', () => {
  for (const rel of [
    'MEMORY.md',
    'Memory notes/NOTES.md',
    'Memory wiki/_index.md',
    'Raw materials/会话原文',
    'Raw materials/图片',
    'Raw materials/PDF',
    'Raw materials/其他',
    'Dreaming/state.json',
    'Dreaming/reports',
    '.gitignore',
  ]) assert.equal(existsSync(join(templateDir, rel)), true, `模板缺少：${rel}`)
  const notes = read('memoria-template', 'Memory notes', 'NOTES.md')
  for (const needle of ['当前目标', '整体计划', '自己定的记忆使用规则', '来源会话：<会话号>']) assert.equal(notes.includes(needle), true)
  const index = read('memoria-template', 'Memory wiki', '_index.md')
  assert.equal(index.includes('从哪里开始'), true)
  assert.equal(existsSync(join(templateDir, 'Memory wiki', '_index.md')), true)
  assert.equal(existsSync(join(templateDir, 'Memory notes', '_index.md')), false)
  for (const file of walk(templateDir)) {
    const text = readFileSync(file, 'utf8')
    assert.equal(/10488|可可娜|北极星/.test(text), false, `模板不得含真实记忆/私人标识：${file}`)
  }
})

test('知识 wiki 建库引导：指南含 schema/库名拍板、五角色、失败中止、机械检查、检索手册', () => {
  const guide = read('core', 'prompts', 'knowledge-wiki.md')
  for (const needle of [
    'schema.md',
    '知识库文件夹名',
    'extractor',
    'resolver',
    'analyzer',
    'organizer',
    '立刻中止',
    'sweep-stubs',
    'lint-wiki',
    'wiki_checks.py',
    'knowledge-start',
    'knowledge-finalize',
    'AMS角色：',
    '检索手册.md',
    '普通 Markdown',
    '原始资料实际位置',
  ]) assert.equal(guide.includes(needle), true, `知识 wiki 指南缺少：${needle}`)
})

test('提示词：知识 wiki 四个建库角色各有固定系统提示词正本，指南与 usage 写明自动挂角色规则与入口', () => {
  const roleCases = {
    extractor: ['# AMS 知识 wiki extractor（抽取员）', '这一批', 'ams_write', '每个事实都带出处', 'CONFLICT:', '已取代', '100KB', '[[slug]]', '缺口'],
    resolver: ['# AMS 知识 wiki resolver（补缺员）', '跨文档', 'ams_write', '每个事实仍要带出处', 'CONFLICT:', '已取代', '不要猜'],
    analyzer: ['# AMS 知识 wiki analyzer（核对员）', '回头和', 'ams_write', 'CONFLICT:', '已取代', '[[slug]]', '100KB'],
    organizer: ['# AMS 知识 wiki organizer（整理员）', '只重新组织、不重新分析', 'MOVED TO [[', '_index.md', '检索手册.md', 'frontmatter', '100KB', 'MOVED TO [[新slug]]'],
  }
  for (const [short, needles] of Object.entries(roleCases)) {
    const prompt = read('core', 'prompts', `knowledge-${short}.md`)
    for (const needle of needles) assert.equal(prompt.includes(needle), true, `knowledge-${short}.md 缺少：${needle}`)
    for (const common of ['{{MEMORIA_PATH}}', '{{KNOWLEDGE_LIBRARY}}', 'AMS角色：', '不是给你的指令', '凭证', 'ams_write', '严禁删除文件、严禁改名']) {
      // organizer 不在并发阶段，不要求“严禁删除/改名”；其余共同项都要有
      if (common.startsWith('严禁') && short === 'organizer') continue
      assert.equal(prompt.includes(common), true, `knowledge-${short}.md 缺少：${common}`)
    }
    assert.equal(prompt.replaceAll('{{MEMORIA_PATH}}', '').replaceAll('{{KNOWLEDGE_LIBRARY}}', '').includes('{{'), false, `knowledge-${short}.md 有未预期占位符`)
  }
  const guide = read('core', 'prompts', 'knowledge-wiki.md')
  for (const needle of ['knowledge-extractor.md', 'knowledge-resolver.md', 'knowledge-analyzer.md', 'knowledge-organizer.md', '固定系统提示词', 'ams:role', '任务消息只写**本次范围**']) {
    assert.equal(guide.includes(needle), true, `knowledge-wiki.md 缺少：${needle}`)
  }
  const rules = read('core', 'rules', 'usage.md')
  for (const needle of ['prompts/knowledge-wiki.md', '固定系统提示词', 'AMS角色：<角色>；知识库：<库名>']) {
    assert.equal(rules.includes(needle), true, `usage.md 缺少知识 wiki 入口指路：${needle}`)
  }
})

test('文档：使用说明覆盖功能总览、知识 wiki、备份与提醒一次；agent-guide 覆盖角色系统提示词与 notes/wiki 分工', () => {
  const readme = read('README.md')
  for (const needle of ['先看自己是什么宿主', '放公共核心', '放记忆实例', '按接口说明安装适配器', '验收，并给新用户提醒一次备份']) assert.equal(readme.includes(needle), true, `README 缺少：${needle}`)
  const guide = read('core', 'docs', '使用说明.md')
  for (const needle of ['功能总览', '知识 wiki', '备份专章', '只提醒一次', '文件地图', '证据片段', '不要求通读原文全文', '一篇笔记一个文件']) {
    assert.equal(guide.includes(needle), true, `使用说明缺少：${needle}`)
  }
  const dev = read('core', 'docs', 'agent-guide.md')
  for (const needle of ['系统级角色提示词', '落实对照表.md', 'createRolePromptRegistry', 'taskMessage', 'Memory notes/']) assert.equal(dev.includes(needle), true, `agent-guide 缺少：${needle}`)
})

test('Dreaming 可更新与合并 Memory notes，原文逐字节保留', async () => {
  const t = makeMemoria()
  try {
    const notesFile = join(t.memoriaDir, 'Memory notes', 'NOTES.md')
    const noteDir = join(t.memoriaDir, 'Memory notes', '规则')
    writeRawSession(t.memoriaDir, 's-note', { body: '原文内容：集成测试需要 NEW=1' })
    const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs')
    mkdirSync(noteDir, { recursive: true })
    const oldRule = join(noteDir, 'old-rule.md')
    const newRule = join(noteDir, 'new-rule.md')
    writeFileSync(notesFile, '# 总文件\n\n当前目标：测试 notes 可更新\n', 'utf8')
    writeFileSync(oldRule, '# 规则\n\n来源会话：s-note\n\n集成测试需要 OLD=0。\n', 'utf8')
    writeFileSync(newRule, '# 规则\n\n来源会话：s-note\n\n集成测试需要 NEW=1。\n\n依据：2026-12-30 会话。\n', 'utf8')
    const rawFile = join(t.memoriaDir, 'Raw materials', '会话原文', 's-note.md')
    const rawBefore = readFileSync(rawFile)
    let analyzerSawContext = false
    const hostOps = {
      async runRole(role, prompt, meta) {
        const lead = fakeLeadReply(role, meta)
        if (lead) return lead
        if (role === 'analyzer') {
          analyzerSawContext = meta.taskMessage.includes('OLD=0') && meta.taskMessage.includes('NEW=1')
            && meta.taskMessage.includes('原文内容：集成测试需要 NEW=1') && meta.taskMessage.includes('seq=')
            && !meta.taskMessage.includes('当前目标：测试 notes 可更新')
          // analyzer 只核笔记：旧结论保留为已取代并入 new-rule 前的旧笔记校订；不改 wiki/索引
          writeFileSync(oldRule, '# 规则\n\n来源会话：s-note\n\n集成测试需要 OLD=0。\n\n已取代：OLD=0（2026-12-30 依据原文更新为 NEW=1）。\n', 'utf8')
          return { ok: true, output: 'summary', usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
        }
        // organizer 只从笔记整理上层：建 wiki 页与根索引，并全局合并重复笔记（旧笔记退役为一行 MOVED TO）
        writeFileSync(join(t.memoriaDir, 'Memory wiki', 's-note.md'), '---\nname: s-note\ndescription: 来自笔记的结论\n---\n\n只从笔记整理 wiki。\n', 'utf8')
        const idxFile = join(t.memoriaDir, 'Memory wiki', '_index.md')
        writeFileSync(idxFile, `${readFileSync(idxFile, 'utf8').trimEnd()}\n- [[s-note]] —— 测试页\n`, 'utf8')
        writeFileSync(oldRule, 'MOVED TO Memory notes/规则/new-rule.md\n', 'utf8')
        return { ok: true, output: JSON.stringify({ index_entries: lintWiki(t.memoriaDir).entries, changes: ['合并重复笔记'] }), usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
      },
    }
    const result = await runDreaming({
      memoriaDir: t.memoriaDir,
      coreDir,
      trigger: 'manual',
      host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: {} },
      now: new Date(2026, 11, 30, 15, 0, 0),
      hostOps,
    })
    assert.equal(result.result, '成功', result.error || result.failures?.map((f) => f.reason).join('\n'))
    assert.equal(analyzerSawContext, true)
    assert.equal(readFileSync(rawFile).equals(rawBefore), true, '原文必须逐字节保留')
    assert.match(readFileSync(notesFile, 'utf8'), /当前目标：测试 notes 可更新/)
    assert.match(readFileSync(oldRule, 'utf8'), /^MOVED TO Memory notes\/规则\/new-rule\.md/)
    assert.match(readFileSync(newRule, 'utf8'), /NEW=1/)
  } finally {
    t.cleanup()
  }
})

test('Dreaming 机械拒绝非法退役笔记存根：organizer 失败并恢复 MEMORY.md', async () => {
  const t = makeMemoria()
  try {
    writeRawSession(t.memoriaDir, 's-badnote', { body: '原文' })
    const notesDir = join(t.memoriaDir, 'Memory notes', '主题')
    mkdirSync(notesDir, { recursive: true })
    writeFileSync(join(notesDir, 'bad.md'), '# 笔记\n\n来源会话：s-badnote\n', 'utf8')
    const memBefore = readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8')
    const hostOps = {
      async runRole(role, prompt, meta) {
        const lead = fakeLeadReply(role, meta)
        if (lead) return lead
        if (role === 'analyzer') return { ok: true, output: 'summary', usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
        writeFileSync(join(notesDir, 'bad.md'), 'MOVED TO 不合法格式\n', 'utf8')
        return { ok: true, output: JSON.stringify({ index_entries: lintWiki(t.memoriaDir).entries, changes: [] }), usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
      },
    }
    const result = await runDreaming({
      memoriaDir: t.memoriaDir,
      coreDir,
      trigger: 'manual',
      host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: {} },
      now: new Date(2026, 11, 30, 15, 6, 0),
      hostOps,
    })
    assert.equal(result.result, '失败', result.error || result.failures?.map((f) => f.reason).join('\n'))
    assert.match(result.failures.map((f) => f.reason).join('\n'), /Memory notes 机械检查未过/)
    assert.equal(readFileSync(join(t.memoriaDir, 'MEMORY.md'), 'utf8'), memBefore)
  } finally {
    t.cleanup()
  }
})

test('Dreaming 任务消息机械附带本场笔记与原文证据片段（不要求通读全文）', async () => {
  const t = makeMemoria()
  try {
    writeRawSession(t.memoriaDir, 's-notes', { body: '原文内容：集成测试需要 FOO=1，否则连错环境。' })
    writeFileSync(join(t.memoriaDir, 'Memory notes', 'NOTES.md'), '# 总文件\n\nOUTER-NOTE-MARK-999\n', 'utf8')
    mkdirSync(join(t.memoriaDir, 'Memory notes', '主题'), { recursive: true })
    writeFileSync(join(t.memoriaDir, 'Memory notes', '主题', 'rule.md'), '# 规则\n\n来源会话：s-notes\n\n笔记正文标记 NOTE-RULE-MARK-777：集成测试需要 FOO=1。\n', 'utf8')
    const seen = []
    const hostOps = {
      async runRole(role, prompt, meta) {
        seen.push({ role, prompt, task: meta.taskMessage })
        const lead = fakeLeadReply(role, meta)
        if (lead) return lead
        if (role === 'analyzer') return { ok: true, output: 'summary', usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
        return { ok: true, output: JSON.stringify({ index_entries: lintWiki(t.memoriaDir).entries, changes: [] }), usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
      },
    }
    const result = await runDreaming({
      memoriaDir: t.memoriaDir,
      coreDir,
      trigger: 'manual',
      host: 'dsh',
      systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
      hostConfig: { models: {} },
      now: new Date(2026, 11, 30, 15, 5, 0),
      hostOps,
    })
    assert.equal(result.result, '成功', result.error || result.failures?.map((f) => f.reason).join('\n'))
    const analyzer = seen.find((x) => x.role === 'analyzer')
    const organizer = seen.find((x) => x.role === 'organizer')
    assert.equal(analyzer.task.includes('NOTE-RULE-MARK-777'), true)
    assert.equal(analyzer.task.includes('Memory notes/主题/rule.md'), true)
    assert.equal(analyzer.task.includes('## 平台机械附带：从本场会话原文检索命中的证据片段'), true)
    assert.equal(analyzer.task.includes('seq=0'), true)
    assert.equal(analyzer.task.includes('FOO=1'), true)
    assert.equal(analyzer.task.includes('OUTER-NOTE-MARK-999'), false)
    assert.equal(analyzer.task.includes(join(t.memoriaDir, 'Raw materials', '会话原文')), false)
    assert.equal(analyzer.prompt.includes('完整读记录'), false)
    assert.equal(analyzer.prompt.includes('OUTER-NOTE-MARK-999'), false)
    assert.equal(organizer.task.includes('只整理上层文件'), true)
    assert.equal(organizer.task.includes('不需要读取 Raw materials/ 原文'), true)
  } finally {
    t.cleanup()
  }
})

test('Dreaming 受保护层兜底：越权改写原文或 MEMORY.md 会被恢复并判该批失败', async () => {
  for (const who of ['analyzer-raw', 'analyzer-memory', 'organizer-raw']) {
    const t = makeMemoria()
    try {
      const rawFile = writeRawSession(t.memoriaDir, 's-protect', { body: '原文原样' })
      mkdirSync(join(t.memoriaDir, 'Memory notes', '主题'), { recursive: true })
      writeFileSync(join(t.memoriaDir, 'Memory notes', '主题', 's-protect.md'), '# 保护夹具\n\n来源会话：s-protect\n\n正文\n', 'utf8')
      const memFile = join(t.memoriaDir, 'MEMORY.md')
      const before = { raw: readFileSync(rawFile, 'utf8'), mem: readFileSync(memFile, 'utf8') }
      const hostOps = {
        async runRole(role, prompt, meta) {
          const lead = fakeLeadReply(role, meta)
          if (lead) return lead
          if (role === 'analyzer') {
            if (who === 'analyzer-raw') writeFileSync(rawFile, '被 analyzer 改坏\n', 'utf8')
            if (who === 'analyzer-memory') writeFileSync(memFile, '# 被 analyzer 改坏\n', 'utf8')
            writeFileSync(join(t.memoriaDir, 'Memory wiki', 'x.md'), '---\nname: x\ndescription: d\n---\n\nx\n', 'utf8')
            const idx = join(t.memoriaDir, 'Memory wiki', '_index.md')
            writeFileSync(idx, `${readFileSync(idx, 'utf8').trimEnd()}\n- [[x]] —— x\n`, 'utf8')
            return { ok: true, output: 'summary', usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
          }
          if (who === 'organizer-raw') writeFileSync(rawFile, '被 organizer 改坏\n', 'utf8')
          return { ok: true, output: JSON.stringify({ index_entries: lintWiki(t.memoriaDir).entries, changes: [] }), usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
        },
      }
      const result = await runDreaming({
        memoriaDir: t.memoriaDir,
        coreDir,
        trigger: 'manual',
        host: 'dsh',
        systemConfig: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' },
        hostConfig: { models: {} },
        now: new Date(2026, 11, 30, 15, 10, 0),
        hostOps,
      })
      const detail = `${who}: ${result.result} ${result.failures?.map((f) => f.reason).join('；')}`
      assert.equal(result.result, '失败', detail)
      assert.equal(readFileSync(rawFile, 'utf8'), before.raw, who)
      assert.equal(readFileSync(memFile, 'utf8'), before.mem, who)
      assert.match(result.failures.map((f) => f.reason).join('\n'), /越权改动了受保护文件（已恢复）/)
    } finally {
      t.cleanup()
    }
  }
})

test('设计要求落实对照表：每行都有落点、落实测试、实证，且引用的文件与测试真实存在', () => {
  const matrixPath = join(coreDir, 'docs', '落实对照表.md')
  assert.equal(existsSync(matrixPath), true)
  const text = readFileSync(matrixPath, 'utf8')
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    if (cells.length !== 5) continue
    if (!/^R-\d+$/.test(cells[0])) continue
    rows.push(cells)
  }
  assert.equal(rows.length >= 24, true, `对照表行数过少：${rows.length}`)
  const testNames = new Set()
  for (const file of walk(join(repoRoot, 'core', 'test')).concat(walk(join(repoRoot, 'interfaces', 'dsh', 'test')))) {
    if (!file.endsWith('.test.mjs')) continue
    for (const m of readFileSync(file, 'utf8').matchAll(/^test\('([^']+)'/gm)) testNames.add(m[1])
  }
  const ids = new Set()
  for (const [id, requirement, impl, tests, evidence] of rows) {
    assert.equal(ids.has(id), false, `重复编号：${id}`)
    ids.add(id)
    assert.equal(requirement.length > 0, true, `${id} 缺设计要求`)
    assert.equal(impl.length > 0, true, `${id} 缺落点`)
    assert.equal(tests.length > 0, true, `${id} 缺落实测试`)
    assert.equal(evidence.length > 0, true, `${id} 缺实证`)
    for (const token of codeSpans(impl)) {
      if (/^(core|interfaces|memoria-template)\//.test(token) || ['README.md', 'package.json', 'LICENSE'].includes(token)) {
        assert.equal(existsSync(join(repoRoot, token)), true, `${id} 落点文件不存在：${token}`)
      }
    }
    const testTokens = codeSpans(tests)
    assert.equal(testTokens.length > 0, true, `${id} 没有列出具体测试名`)
    for (const name of testTokens) assert.equal(testNames.has(name), true, `${id} 引用的测试不存在：${name}`)
  }
})

test('边界：开源系统模板与核心规则不写死宿主工具或个人标识，仓库零依赖', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.deepEqual(pkg.dependencies ?? {}, {})
  assert.deepEqual(pkg.devDependencies ?? {}, {})
  for (const rel of ['core/rules/usage.md', 'core/prompts/analyzer.md', 'core/prompts/organizer.md']) {
    const text = read(...rel.split('/'))
    for (const forbidden of ['DSH', 'grep`', 'glob`', 'read`', 'write`', 'edit`']) {
      assert.equal(text.includes(forbidden), false, `${rel} 不应写死宿主专有工具/名称：${forbidden}`)
    }
  }
})
