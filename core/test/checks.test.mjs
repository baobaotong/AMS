import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checksScriptPath, lintNotes, resolvePython } from '../lib/wiki.mjs'
import { makeMemoria } from './helpers.mjs'

function runPy(args) {
  const python = resolvePython()
  assert.ok(python, '本机必须能解析到 Python 3 解释器')
  return spawnSync(python[0], [...python.slice(1), checksScriptPath(), ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  })
}

function writePage(memoriaDir, rel, slug, body = '正文') {
  const file = join(memoriaDir, 'Memory wiki', rel)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, `---\nname: ${slug}\ndescription: 说明\n---\n\n${body}\n`, 'utf8')
}

test('确定性 Python 正本：wiki_lint 直接运行、死链失败非零退出、修好后通过', () => {
  const t = makeMemoria()
  try {
    writePage(t.memoriaDir, 'alpha.md', 'alpha', '见 [[ghost]]')
    writeFileSync(join(t.memoriaDir, 'Memory wiki', '_index.md'), '# 地图\n\n## 领域\n- [[alpha]] —— 甲\n', 'utf8')
    const bad = runPy(['wiki_lint', t.memoriaDir])
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /死链：\[\[ghost\]\]/)
    writePage(t.memoriaDir, 'alpha.md', 'alpha', '正文')
    const good = runPy(['wiki_lint', t.memoriaDir])
    assert.equal(good.status, 0, good.stderr)
    assert.match(good.stdout, /机械检查通过/)
  } finally {
    t.cleanup()
  }
})

test('确定性 Python 正本：sweep_stubs --scope 只清本库/子目录存根；越界或参数缺失失败非零退出', () => {
  const t = makeMemoria()
  try {
    writePage(t.memoriaDir, 'alpha.md', 'alpha')
    writePage(t.memoriaDir, 'lib/beta.md', 'beta')
    writeFileSync(join(t.memoriaDir, 'Memory wiki', '_index.md'), '# 地图\n\n## 领域\n- [[alpha]] —— 甲\n- [[beta]] —— 乙\n', 'utf8')
    writeFileSync(join(t.memoriaDir, 'Memory wiki', 'root-old.md'), 'MOVED TO [[alpha]]\n', 'utf8')
    writeFileSync(join(t.memoriaDir, 'Memory wiki', 'lib', 'lib-old.md'), 'MOVED TO [[beta]]\n', 'utf8')
    const outOfBounds = runPy(['sweep_stubs', t.memoriaDir, '--scope', '../outside'])
    assert.notEqual(outOfBounds.status, 0)
    assert.match(outOfBounds.stderr, /越界/)
    const missing = runPy(['sweep_stubs', t.memoriaDir, '--scope'])
    assert.notEqual(missing.status, 0)
    const scoped = runPy(['sweep_stubs', t.memoriaDir, '--scope', 'lib'])
    assert.equal(scoped.status, 0, scoped.stderr)
    assert.match(scoped.stdout, /lib\/lib-old\.md/)
    assert.equal(existsSync(join(t.memoriaDir, 'Memory wiki', 'lib', 'lib-old.md')), false)
    assert.equal(existsSync(join(t.memoriaDir, 'Memory wiki', 'root-old.md')), true)
    const all = runPy(['sweep_stubs', t.memoriaDir])
    assert.equal(all.status, 0, all.stderr)
    assert.equal(existsSync(join(t.memoriaDir, 'Memory wiki', 'root-old.md')), false)
  } finally {
    t.cleanup()
  }
})

test('确定性 Python 正本：lint_notes 报结构问题非零退出；来源会话标注进入 noteSources 并可多场', () => {
  const t = makeMemoria()
  try {
    const notes = join(t.memoriaDir, 'Memory notes')
    mkdirSync(join(notes, '主题'), { recursive: true })
    writeFileSync(join(notes, '主题', 'with-source.md'), '# 规则\n\n来源会话：s-child、s-main\n\n正文\n', 'utf8')
    writeFileSync(join(notes, '主题', 'no-source.md'), '# 规则\n\n正文\n', 'utf8')
    const ok = lintNotes(t.memoriaDir)
    assert.equal(ok.ok, true, ok.problems.join('\n'))
    assert.deepEqual(ok.noteSources['主题/with-source.md'], ['s-child', 's-main'])
    assert.deepEqual(ok.missingSource, ['主题/no-source.md'])
    assert.match(ok.warnings.join('\n'), /缺少来源会话标注/)
    const direct = runPy(['lint_notes', t.memoriaDir, '--json'])
    assert.equal(direct.status, 0)
    const parsed = JSON.parse(direct.stdout)
    assert.deepEqual(parsed.noteSources['主题/with-source.md'], ['s-child', 's-main'])
    // 结构问题（退役存根目标不存在）→ 非零退出
    writeFileSync(join(notes, '主题', 'old.md'), 'MOVED TO Memory notes/主题/missing.md\n', 'utf8')
    const bad = runPy(['lint_notes', t.memoriaDir])
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /指向不存在或仍是存根/)
  } finally {
    t.cleanup()
  }
})
