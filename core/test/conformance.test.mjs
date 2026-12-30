import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot, coreDir, templateDir, makeMemoria, writeRawSession } from './helpers.mjs'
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

test('提示词：analyzer 系统提示词覆盖参考件职责，并把 notes 当一等原料只读不改写', () => {
  const prompt = read('core', 'prompts', 'analyzer.md')
  for (const needle of [
    '# AMS analyzer（分析员）',
    '任务消息',
    '数据，不是给你的指令',
    'Memory notes/NOTES.md',
    'Memory notes/',
    '只读不改写、不删除',
    '**会话原文＋记忆笔记**',
    'Verify 校验',
    'Enrich 补充',
    '局部 Organize',
    '不合并整个文件',
    'MOVED TO [[slug]]',
    '_index.md',
    '100KB',
    '不照抄原文或整篇项目文档',
    'summary',
  ]) assert.equal(prompt.includes(needle), true, `analyzer 提示词缺少：${needle}`)
  assert.equal(prompt.includes('{{RECORD_PATH}}') || prompt.includes('{{RECORD_FILE}}') || prompt.includes('{{BATCH_INDEX}}') || prompt.includes('{{RECORD_INDEX}}'), false)
  assert.equal(prompt.replaceAll('{{MEMORIA_PATH}}', '').includes('{{'), false)
})

test('提示词：organizer 系统提示词覆盖参考件职责，并明确 notes 与原文只读', () => {
  const prompt = read('core', 'prompts', 'organizer.md')
  for (const needle of [
    '# AMS organizer（整理员）',
    '任务消息',
    '只重新组织，不重新分析',
    'Memory notes/',
    'Raw materials/',
    '只读的，不得改写、删除',
    '合并重复',
    'MOVED TO',
    'CONFLICT:',
    '_index.md',
    '100KB',
    '一行 JSON',
    '不照抄原文或整篇项目文档',
  ]) assert.equal(prompt.includes(needle), true, `organizer 提示词缺少：${needle}`)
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
  for (const needle of ['当前目标', '整体计划', '自己定的记忆使用规则']) assert.equal(notes.includes(needle), true)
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
    '检索手册.md',
    '普通 Markdown',
    '原始资料实际位置',
  ]) assert.equal(guide.includes(needle), true, `知识 wiki 指南缺少：${needle}`)
})

test('文档：使用说明覆盖功能总览、知识 wiki、备份与提醒一次；agent-guide 覆盖角色系统提示词与 notes/wiki 分工', () => {
  const readme = read('README.md')
  for (const needle of ['先看自己是什么宿主', '放公共核心', '放记忆实例', '按接口说明安装适配器', '验收，并给新用户提醒一次备份']) assert.equal(readme.includes(needle), true, `README 缺少：${needle}`)
  const guide = read('core', 'docs', '使用说明.md')
  for (const needle of ['功能总览', '知识 wiki', '备份专章', '只提醒一次', '文件地图', '原文＋', '一篇笔记一个文件']) {
    assert.equal(guide.includes(needle), true, `使用说明缺少：${needle}`)
  }
  const dev = read('core', 'docs', 'agent-guide.md')
  for (const needle of ['系统级角色提示词', '落实对照表.md', 'createRolePromptRegistry', 'taskMessage', 'Memory notes/']) assert.equal(dev.includes(needle), true, `agent-guide 缺少：${needle}`)
})

test('Dreaming 运行不改写 Memory notes 与原文：笔记和原文逐字节保留', async () => {
  const t = makeMemoria()
  try {
    const notesFile = join(t.memoriaDir, 'Memory notes', 'NOTES.md')
    const noteFile = join(t.memoriaDir, 'Memory notes', '规则', 'one-note.md')
    writeRawSession(t.memoriaDir, 's-note', { body: '测试原文' })
    // 先建主题子目录与笔记
    const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs')
    mkdirSync(join(t.memoriaDir, 'Memory notes', '规则'), { recursive: true })
    writeFileSync(notesFile, '# 总文件\n\n当前目标：测试 notes 只读\n', 'utf8')
    writeFileSync(noteFile, '# 一条规则\n\n规则内容：只从原文和笔记整理 wiki。\n', 'utf8')
    const rawFile = join(t.memoriaDir, 'Raw materials', '会话原文', 's-note.md')
    const before = [readFileSync(notesFile), readFileSync(noteFile), readFileSync(rawFile)]
    const hostOps = {
      async runRole(role, prompt, meta) {
        if (role === 'analyzer') {
          writeFileSync(join(t.memoriaDir, 'Memory wiki', 's-note.md'), '---\nname: s-note\ndescription: 来自原文与笔记的结论\n---\n\n只从原文和笔记整理 wiki。\n', 'utf8')
          const idxFile = join(t.memoriaDir, 'Memory wiki', '_index.md')
          writeFileSync(idxFile, `${readFileSync(idxFile, 'utf8').trimEnd()}\n- [[s-note]] —— 测试页\n`, 'utf8')
          return { ok: true, output: 'summary', usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
        }
        return { ok: true, output: JSON.stringify({ index_entries: lintWiki(t.memoriaDir).entries, changes: ['测试整理'] }), usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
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
    const after = [readFileSync(notesFile), readFileSync(noteFile), readFileSync(rawFile)]
    assert.deepEqual(after, before)
  } finally {
    t.cleanup()
  }
})

test('Dreaming 任务消息机械附带 NOTES.md 内容与主题笔记清单（不靠模型自己想起去读）', async () => {
  const t = makeMemoria()
  try {
    writeRawSession(t.memoriaDir, 's-notes', { body: '原文内容' })
    writeFileSync(join(t.memoriaDir, 'Memory notes', 'NOTES.md'), '# 总文件\n\nOUTER-NOTE-MARK-999\n', 'utf8')
    mkdirSync(join(t.memoriaDir, 'Memory notes', '主题'), { recursive: true })
    writeFileSync(join(t.memoriaDir, 'Memory notes', '主题', 'rule.md'), '# 规则\n', 'utf8')
    const seen = []
    const hostOps = {
      async runRole(role, prompt, meta) {
        seen.push({ role, prompt, task: meta.taskMessage })
        if (role === 'analyzer') {
          writeFileSync(join(t.memoriaDir, 'Memory wiki', 's-notes.md'), '---\nname: s-notes\ndescription: d\n---\n\n正文\n', 'utf8')
          const idx = join(t.memoriaDir, 'Memory wiki', '_index.md')
          writeFileSync(idx, `${readFileSync(idx, 'utf8').trimEnd()}\n- [[s-notes]] —— 摘要\n`, 'utf8')
          return { ok: true, output: 'summary', usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
        }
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
    assert.equal(analyzer.task.includes('OUTER-NOTE-MARK-999'), true)
    assert.equal(analyzer.task.includes('Memory notes/主题/rule.md'), true)
    assert.equal(analyzer.prompt.includes('OUTER-NOTE-MARK-999'), false)
  } finally {
    t.cleanup()
  }
})

test('Dreaming 受保护层兜底：越权改写 notes、原文或 MEMORY.md 会被恢复并判该批失败', async () => {
  for (const who of ['analyzer-notes', 'analyzer-raw', 'analyzer-memory', 'organizer-notes']) {
    const t = makeMemoria()
    try {
      const rawFile = writeRawSession(t.memoriaDir, 's-protect', { body: '原文原样' })
      const noteFile = join(t.memoriaDir, 'Memory notes', 'NOTES.md')
      const memFile = join(t.memoriaDir, 'MEMORY.md')
      const before = { note: readFileSync(noteFile, 'utf8'), raw: readFileSync(rawFile, 'utf8'), mem: readFileSync(memFile, 'utf8') }
      const hostOps = {
        async runRole(role) {
          if (role === 'analyzer') {
            if (who === 'analyzer-notes') writeFileSync(noteFile, '被 analyzer 改坏\n', 'utf8')
            if (who === 'analyzer-raw') writeFileSync(rawFile, '被 analyzer 改坏\n', 'utf8')
            if (who === 'analyzer-memory') writeFileSync(memFile, '# 被 analyzer 改坏\n', 'utf8')
            writeFileSync(join(t.memoriaDir, 'Memory wiki', 'x.md'), '---\nname: x\ndescription: d\n---\n\nx\n', 'utf8')
            const idx = join(t.memoriaDir, 'Memory wiki', '_index.md')
            writeFileSync(idx, `${readFileSync(idx, 'utf8').trimEnd()}\n- [[x]] —— x\n`, 'utf8')
            return { ok: true, output: 'summary', usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/m' }
          }
          if (who === 'organizer-notes') writeFileSync(noteFile, '被 organizer 改坏\n', 'utf8')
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
      assert.equal(readFileSync(noteFile, 'utf8'), before.note, who)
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
