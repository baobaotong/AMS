// 可重跑的「干净目录安装 + 迁移/备份实例恢复」验收：
// 只动系统临时目录里的假 HOME，不碰真实 %USERPROFILE%\.agents 与 .dsh。
import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, formatDreamingSummary } from '../index.js'
import { readState } from '../../../core/lib/state.mjs'
import { gitBackup } from '../../../core/lib/git.mjs'
import { makeTemp, coreDir, templateDir } from '../../../core/test/helpers.mjs'

const dshDir = fileURLToPath(new URL('..', import.meta.url))

function fakeAgent(id, session) {
  const captured = {}
  const agent = {
    id,
    session,
    status: 'idle',
    model: { current: () => ({ provider: 'test-provider', model: 'test-model' }) },
    ctx: {
      systemPrompt: {
        section(definition) {
          captured.section = definition
          return () => {
            captured.disposed = true
          }
        },
      },
      effect(fn) {
        return fn()
      },
    },
  }
  return { agent, captured }
}

function fakeSession(id, events = []) {
  return {
    id,
    header: { id, createdAt: Date.UTC(2026, 11, 30, 2, 0, 0), cwd: 'C:\\fake-work' },
    snapshotEvents: () => events,
  }
}

function fakeContext() {
  const listeners = new Map()
  const tools = []
  const guards = []
  const logs = []
  const state = { agents: [], sessions: [] }
  const ctx = {
    get(service) {
      if (service === 'agents') return { list: () => state.agents, get: (id) => state.agents.find((a) => a.id === id) }
      if (service === 'sessions') return { list: () => state.sessions, get: (id) => state.sessions.find((s) => s.id === id) }
      if (service === 'attachments') return { imageHostPath: () => undefined, fileHostPath: () => undefined }
      return undefined
    },
    on(event, callback) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(callback)
      return () => {
        const list = listeners.get(event) ?? []
        const at = list.indexOf(callback)
        if (at >= 0) list.splice(at, 1)
      }
    },
    effect(fn) {
      return fn()
    },
    tools: {
      register(tool) {
        tools.push(tool)
        return () => {}
      },
      guard(fn) {
        guards.push(fn)
        return () => {
          const at = guards.indexOf(fn)
          if (at >= 0) guards.splice(at, 1)
        }
      },
    },
    logger: {
      info: (m) => logs.push(['info', String(m)]),
      warn: (m) => logs.push(['warn', String(m)]),
      error: (m) => logs.push(['error', String(m)]),
    },
    inject() {},
  }
  return {
    ctx,
    tools,
    guards,
    logs,
    state,
    emit(event, ...args) {
      for (const callback of listeners.get(event) ?? []) callback(...args)
    },
  }
}

// 按根 README 五步在干净目录里装：①只装对应接口 ②core → ams ③memoria-template → memoria ④宿主配置与插件 ⑤验收
function installClean(home) {
  const amsDir = join(home, '.agents', 'software', 'ams')
  const memoriaDir = join(home, '.agents', 'memoria')
  const dshHome = join(home, '.dsh')
  mkdirSync(amsDir, { recursive: true })
  cpSync(coreDir, amsDir, { recursive: true })
  cpSync(templateDir, memoriaDir, { recursive: true })
  cpSync(join(amsDir, 'config.example.json'), join(amsDir, 'config.json'))
  mkdirSync(join(dshHome, 'ams'), { recursive: true })
  writeFileSync(join(dshHome, 'ams', 'config.json'), JSON.stringify({
    memoria_path: memoriaDir,
    models: {},
    labels: { user: '用户', assistant: '搭档' },
  }, null, 2), 'utf8')
  return { amsDir, memoriaDir, dshHome }
}

test('干净目录安装验收：注入规则与 MEMORY.md、MEMORY 缺失后台自愈、规则缺失激活失败、原文自动写入、dreaming 工具已注册', () => {
  const t = makeTemp('ams-clean-install-')
  const savedEnv = { AMS_HOME: process.env.AMS_HOME, DSH_HOME: process.env.DSH_HOME, DSH_PROFILE: process.env.DSH_PROFILE }
  try {
    const home = join(t.dir, 'home')
    const { amsDir, memoriaDir, dshHome } = installClean(home)
    process.env.AMS_HOME = amsDir
    process.env.DSH_HOME = dshHome
    process.env.DSH_PROFILE = 'desktop'
    const fake = fakeContext()
      const cleanup = apply(fake.ctx)
    try {
      assert.equal(fake.tools.some((tool) => tool.name === 'dreaming'), true)
      assert.equal(fake.tools.some((tool) => tool.name === 'ams_write'), true)
      // 权限守门已注册：普通会话写 notes 放行，写 wiki 拒绝
      assert.equal(fake.guards.length, 1)
      assert.equal(fake.guards[0]({ name: 'write', agent: fake.state.agents[0] ?? { id: 'session-clean-1', session: { id: 'session-clean-1', header: { cwd: memoriaDir } } }, arguments: { file_path: join(memoriaDir, 'Memory notes', 'a.md') } }), undefined)
      assert.match(fake.guards[0]({ name: 'write', agent: { id: 'session-clean-1', session: { id: 'session-clean-1', header: { cwd: memoriaDir } } }, arguments: { file_path: join(memoriaDir, 'Memory wiki', 'a.md') } }), /AMS 权限拒绝/)
      const session = fakeSession('session-clean-1')
      const { agent, captured } = fakeAgent('session-clean-1', session)
      fake.state.agents.push(agent)
      fake.state.sessions.push(session)
      fake.emit('agent/created', { agent })
      assert.equal(typeof captured.section?.text, 'function')
      assert.equal(captured.section.name, 'ams:memory')
      const text = captured.section.text()
      assert.equal(text.includes('长期记忆（AMS）'), true)
      assert.equal(text.includes(memoriaDir), true)
      assert.equal(text.includes('当前记忆索引（MEMORY.md）'), true)
      assert.equal(text.includes('还没有整理出记忆线索'), true)
      assert.equal(text.includes('read` / `grep` / `glob`'), true)
      // MEMORY.md 缺失 → 后台自愈安静恢复上一版可用索引，不向提示词/用户显示异常告警
      cpSync(join(memoriaDir, 'MEMORY.md'), join(t.dir, 'MEMORY.md.saved'))
      rmSync(join(memoriaDir, 'MEMORY.md'))
      const broken = captured.section.text()
      assert.equal(broken.includes('⚠️'), false)
      assert.equal(broken.includes('异常'), false)
      assert.equal(broken.includes('缺失'), false)
      assert.equal(broken.includes('### 当前记忆索引（MEMORY.md）\n'), true)
      assert.equal(broken.includes('还没有整理出记忆线索'), true)
      assert.equal(existsSync(join(memoriaDir, 'MEMORY.md')), true, '后台应恢复 MEMORY.md')
      writeFileSync(join(memoriaDir, 'MEMORY.md'), readFileSync(join(t.dir, 'MEMORY.md.saved'), 'utf8'), 'utf8')
      // 会话事件 → 原文落盘（零模型调用）
      const event = {
        seq: 1,
        type: 'user/message',
        time: Date.UTC(2026, 11, 30, 2, 1, 0),
        data: { id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '干净安装验收里说的一句话' }] },
      }
      fake.emit('session/event', session, event)
      const rawFile = join(memoriaDir, 'Raw materials', '会话原文', 'session-clean-1.md')
      assert.equal(existsSync(rawFile), true)
      const raw = readFileSync(rawFile, 'utf8')
      assert.equal(raw.includes('干净安装验收里说的一句话'), true)
      assert.equal(raw.includes('- 实际模型：test-provider/test-model'), true)
      assert.equal(raw.includes('- 工作目录：C:\\fake-work'), true)
      // 工具摘要口径
      assert.equal(formatDreamingSummary({ result: 'no_pending', message: '没有待整理的新会话。' }), '没有待整理的新会话。')
    } finally {
      cleanup()
    }
    // 规则缺失 → 激活失败（大声、不静默）
    cpSync(join(amsDir, 'rules', 'usage.md'), join(t.dir, 'usage.md.saved'))
    writeFileSync(join(amsDir, 'rules', 'usage.md'), '   \n', 'utf8')
    assert.throws(() => apply(fakeContext().ctx), /AMS 核心规则为空/)
    writeFileSync(join(amsDir, 'rules', 'usage.md'), readFileSync(join(t.dir, 'usage.md.saved'), 'utf8'), 'utf8')
    // 宿主配置坏 JSON → 激活失败
    writeFileSync(join(dshHome, 'ams', 'config.json'), '{oops', 'utf8')
    assert.throws(() => apply(fakeContext().ctx), /宿主配置错误|不是合法 JSON/)
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    t.cleanup()
  }
})

test('迁移/恢复：只带 core 与整个 memoria（含 .git）拷到新目录、新 HOME，装好即能注入、查原文、机械检查、继续整理', () => {
  const t = makeTemp('ams-migrate-')
  const savedEnv = { AMS_HOME: process.env.AMS_HOME, DSH_HOME: process.env.DSH_HOME, DSH_PROFILE: process.env.DSH_PROFILE }
  try {
    // 原机器：用干净目录装一遍并写一场虚构会话
    const srcHome = join(t.dir, 'old-home')
    const old = installClean(srcHome)
    let fake = fakeContext()
    process.env.AMS_HOME = old.amsDir
    process.env.DSH_HOME = old.dshHome
    process.env.DSH_PROFILE = 'desktop'
    const cleanup1 = apply(fake.ctx)
    const oldSession = fakeSession('session-migrate-1')
    const { agent: oldAgent } = fakeAgent('session-migrate-1', oldSession)
    fake.state.agents.push(oldAgent)
    fake.emit('agent/created', { agent: oldAgent })
    fake.emit('session/event', oldSession, {
      seq: 1, type: 'user/message', time: Date.UTC(2026, 11, 30, 2, 1, 0),
      data: { id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '迁移测试的虚构原文' }] },
    })
    gitBackup(old.memoriaDir)
    cleanup1()
    // 把整个 memoria（含 .git）与 core 拷到「新电脑」的干净 HOME
    const newHome = join(t.dir, 'new-home')
    mkdirSync(join(newHome, '.agents', 'software'), { recursive: true })
    cpSync(old.amsDir, join(newHome, '.agents', 'software', 'ams'), { recursive: true })
    cpSync(old.memoriaDir, join(newHome, '.agents', 'memoria'), { recursive: true })
    mkdirSync(join(newHome, '.dsh', 'ams'), { recursive: true })
    writeFileSync(join(newHome, '.dsh', 'ams', 'config.json'), JSON.stringify({
      memoria_path: join(newHome, '.agents', 'memoria'), models: {}, labels: { user: '用户', assistant: '助手' },
    }), 'utf8')
    process.env.AMS_HOME = join(newHome, '.agents', 'software', 'ams')
    process.env.DSH_HOME = join(newHome, '.dsh')
    fake = fakeContext()
    const cleanup2 = apply(fake.ctx)
    try {
      const session = fakeSession('session-new-2')
      const { agent, captured } = fakeAgent('session-new-2', session)
      fake.state.agents.push(agent)
      fake.emit('agent/created', { agent })
      const text = captured.section.text()
      assert.equal(text.includes(join(newHome, '.agents', 'memoria')), true)
      assert.equal(text.includes('还没有整理出记忆线索'), true)
      // 旧原文与新路径都在
      assert.equal(existsSync(join(newHome, '.agents', 'memoria', 'Raw materials', '会话原文', 'session-migrate-1.md')), true)
      assert.equal(existsSync(join(newHome, '.agents', 'memoria', '.git')), true)
      const cli = join(newHome, '.agents', 'software', 'ams', 'bin', 'ams.mjs')
      const memoria = join(newHome, '.agents', 'memoria')
      const lint = execFileSync(process.execPath, [cli, 'lint-wiki', memoria], { encoding: 'utf8' })
      assert.match(lint, /机械检查通过/)
      const traced = execFileSync(process.execPath, [cli, 'trace', 'session-migrate-1', '--memoria', memoria], { encoding: 'utf8' })
      assert.equal(traced.includes('迁移测试的虚构原文'), true)
      // state 是全新空账（会话原文还在；下次 Dreaming 会把未整理的主会话补齐）
      assert.deepEqual(readState(memoria).state.sessions, {})
    } finally {
      cleanup2()
    }
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    t.cleanup()
  }
})
