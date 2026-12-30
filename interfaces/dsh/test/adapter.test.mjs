import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMirror, formatLocalTime, safeFileName } from '../lib/mirror.mjs'
import { buildMemorySection, buildHostNote } from '../lib/inject.mjs'
import { collectUsageFromSession, createRolePromptRegistry, createRoleRunner, createUsageTracker } from '../lib/dreaming-host.mjs'
import { createDreamingTool, formatDreamingSummary, loadCore } from '../index.js'
import { createMemoryGuard, createKnowledgeWriteTool, extractWriteTargets, restrictSubagentTools } from '../lib/guard.mjs'
import { makeTemp, makeMemoria } from '../../../core/test/helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const coreDir = resolve(here, '..', '..', '..', 'core')
const core = loadCore(coreDir)

function ev(seq, type, data, time = Date.UTC(2026, 11, 30, 2, seq, 0)) {
  return { seq, type, data, time }
}

function fakeSession({ id = 'sess-1', header = {}, events = [] } = {}) {
  return {
    id,
    header: { id, createdAt: Date.UTC(2026, 11, 30, 2, 0, 0), cwd: 'C:\\work', ...header },
    snapshotEvents: () => events,
  }
}

test('原文镜像：身份卡/说话人/时间、文字、工具调用与结果、排除项、附件链接与原样拷贝、模型变更、断点不重复', () => {
  const t = makeTemp('ams-mirror-')
  try {
    const memoriaDir = join(t.dir, 'memoria')
    mkdirSync(join(memoriaDir, 'Raw materials', '会话原文'), { recursive: true })
    const imgSrc = join(t.dir, 'normalized.png')
    const pdfSrc = join(t.dir, 'source.pdf')
    writeFileSync(imgSrc, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    writeFileSync(pdfSrc, '%PDF-1.4 fake')
    const attachments = {
      imageHostPath: (ref) => (String(ref.attachmentId) === 'sha256:img' ? imgSrc : undefined),
      fileHostPath: (ref) => (String(ref.attachmentId) === 'sha256:pdf' ? pdfSrc : undefined),
    }
    const logs = []
    const mirror = createMirror({ core, memoriaDir, labels: { user: '用户', assistant: '搭档' }, attachments, log: (m) => logs.push(m) })
    const events = [
      ev(0, 'turn/start', { turn: 1 }),
      ev(1, 'user/message', {
        id: 'm1', role: 'user', source: { kind: 'user' },
        content: [
          { type: 'text', text: '用户说的话原文' },
          { type: 'image', attachment: { attachmentId: 'sha256:img', mediaType: 'image/png', bytes: 7, width: 1, height: 1, name: 'photo.png' } },
          { type: 'file', attachment: { attachmentId: 'sha256:pdf', name: '报告.pdf', bytes: 13 } },
        ],
      }),
      ev(2, 'assistant/message', {
        turn: 1, step: 1, stream: [], usage: { inputTokens: 10, outputTokens: 5 },
        message: { role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm1' }, content: [
          { type: 'reasoning', text: '这是内部思考不该进原文' },
          { type: 'text', text: '搭档回复的完整文字' },
          { type: 'tool-call', id: 'c1', name: 'read', arguments: '{"path":"x"}' },
        ] },
      }),
      ev(3, 'tool/call', { turn: 1, step: 1, callId: 'c1', name: 'read', arguments: '{"path":"a.md","lines":[1,2]}' }),
      ev(4, 'tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '工具返回的原文内容' }] } }),
      ev(5, 'user/message', { id: 'm2', role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: 'SCHEDULE REMINDER 不该进原文' }] }),
      ev(6, 'assistant/attempt', { turn: 1, step: 2, stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: ['流式半截草稿'] }] }),
      ev(7, 'assistant/message', {
        turn: 1, step: 2, stream: [],
        message: { role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm2' }, content: [{ type: 'text', text: '换模型后的回复' }] },
      }),
      ev(8, 'system/message', { turn: 1, step: 2, message: { role: 'system', content: [{ type: 'text', text: '系统提示词不该进原文' }] } }),
      ev(9, 'tool/result', { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'c9', content: [{ type: 'text', text: '出错了' }] }, error: { name: 'ToolError', code: 'E_FAIL', reason: '坏了' } }),
    ]
    const session = fakeSession({ events })
    mirror.attachAgent({ id: 'sess-1', session, model: { current: () => ({ provider: 'p', model: 'm1' }) } })
    for (const e of events) mirror.onSessionEvent(session, e)
    const rawFile = join(memoriaDir, 'Raw materials', '会话原文', 'sess-1.md')
    const text = readFileSync(rawFile, 'utf8')
    // 身份卡
    for (const expected of ['- 会话号：sess-1', `- 开始时间：${formatLocalTime(Date.UTC(2026, 11, 30, 2, 0, 0))}`, '- 来源入口：dsh (desktop)', '- 实际模型：p/m1 → p/m2', '- 父会话号：', '- 工作目录：C:\\work']) {
      assert.equal(text.includes(expected), true, `身份卡缺少：${expected}\n${text.slice(0, 600)}`)
    }
    assert.equal((text.match(/### \[/g) ?? []).length, 6, `应记录 用户+回复+工具调用+工具结果+回复+出错结果 共6条\n${text}`)
    assert.equal(text.includes('用户说的话原文'), true)
    assert.equal(text.includes('搭档回复的完整文字'), true)
    assert.equal(text.includes('这是内部思考不该进原文'), false)
    assert.equal(text.includes('SCHEDULE REMINDER'), false)
    assert.equal(text.includes('流式半截草稿'), false)
    assert.equal(text.includes('系统提示词不该进原文'), false)
    assert.equal(text.includes('### [' ) && text.includes('] 工具调用：read'), true)
    assert.equal(text.includes('{"path":"a.md","lines":[1,2]}'), true)
    assert.equal(text.includes('] 工具结果：read'), true)
    assert.equal(text.includes('工具返回的原文内容'), true)
    assert.equal(text.includes('错误：ToolError / E_FAIL / 坏了'), true)
    assert.equal(text.includes('换模型后的回复'), true)
    // 附件：链接 + 原字节拷进对应格式文件夹
    const links = [...text.matchAll(/\[附件：([^\]]+)\]\(<([^>]+)>\)/g)].map((m) => ({ name: m[1], href: m[2] }))
    assert.equal(links.length, 2, text)
    const photo = links.find((l) => l.name === 'photo.png')
    const pdf = links.find((l) => l.name === '报告.pdf')
    assert.match(photo.href, /^\.\.\/图片\//)
    assert.match(pdf.href, /^\.\.\/PDF\//)
    const photoFile = resolve(dirname(rawFile), photo.href)
    const pdfFile = resolve(dirname(rawFile), pdf.href)
    assert.equal(existsSync(photoFile), true)
    assert.equal(readFileSync(photoFile).equals(readFileSync(imgSrc)), true)
    assert.equal(readFileSync(pdfFile, 'utf8'), '%PDF-1.4 fake')
    // 重复事件不重复写
    mirror.onSessionEvent(session, events[1])
    mirror.onSessionEvent(session, events[2])
    const again = readFileSync(rawFile, 'utf8')
    assert.equal((again.match(/搭档回复的完整文字/g) ?? []).length, 1)
    assert.equal((again.match(/用户说的话原文/g) ?? []).length, 1)
    // 新实例断点续写：已有的不重复，只补新 seq
    const mirror2 = createMirror({ core, memoriaDir, labels: { user: '用户', assistant: '搭档' }, attachments })
    const more = [...events, ev(10, 'user/message', { id: 'm3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '断点之后的新消息' }] })]
    const session2 = fakeSession({ events: more })
    mirror2.ensureSession(session2)
    mirror2.onSessionEvent(session2, more.at(-1))
    const final = readFileSync(rawFile, 'utf8')
    assert.equal((final.match(/搭档回复的完整文字/g) ?? []).length, 1)
    assert.equal((final.match(/断点之后的新消息/g) ?? []).length, 1)
    assert.equal(logs.some((l) => /更新身份卡实际模型失败/.test(l)), false)
  } finally {
    t.cleanup()
  }
})

test('子代理会话（父会话号非空）、空结果、无附件路径时的占位', () => {
  const t = makeTemp('ams-mirror2-')
  try {
    const memoriaDir = join(t.dir, 'memoria')
    mkdirSync(join(memoriaDir, 'Raw materials', '会话原文'), { recursive: true })
    const logs = []
    const mirror = createMirror({ core, memoriaDir, labels: { user: '用户', assistant: '搭档' }, attachments: { imageHostPath: () => undefined, fileHostPath: () => undefined }, log: (m) => logs.push(m) })
    const child = fakeSession({ id: 'child-1', header: { parentSession: 'sess-1' }, events: [
      ev(0, 'user/message', { id: 'c', role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: '来自上级的委派任务' }] }),
      ev(1, 'user/message', { id: 'd', role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment: { attachmentId: 'sha256:none', mediaType: 'image/png', bytes: 1, name: 'x.png' } }] }),
    ] })
    mirror.ensureSession(child)
    const text = readFileSync(join(memoriaDir, 'Raw materials', '会话原文', 'child-1.md'), 'utf8')
    assert.equal(text.includes('- 父会话号：sess-1'), true)
    assert.equal(text.includes('委派消息'), true)
    assert.equal(text.includes('来自上级的委派任务'), true)
    assert.equal(text.includes('宿主未提供本地文件，未保存'), true)
    assert.equal(logs.length >= 1, true)
    const sib = fakeSession({ id: 'sess-2', header: { cwd: undefined }, events: [] })
    mirror.ensureSession(sib)
    const text2 = readFileSync(join(memoriaDir, 'Raw materials', '会话原文', 'sess-2.md'), 'utf8')
    assert.equal(text2.includes('- 父会话号：\n'), true)
    assert.equal(text2.includes('- 工作目录：\n'), true)
    assert.equal(safeFileName('a/b:c?.txt'), 'a_b_c_.txt')
  } finally {
    t.cleanup()
  }
})

test('注入：核心规则（替换路径）+ 宿主接口 + MEMORY.md；缺失/为空/超限都不显示异常提示，超限只给上限内内容', () => {
  const t = makeMemoria()
  try {
    const rulesTemplate = readFileSync(join(coreDir, 'rules', 'usage.md'), 'utf8')
    const good = buildMemorySection({ coreDir, core, memoriaDir: t.memoriaDir, rulesTemplate, hostNote: buildHostNote(t.memoriaDir) })
    assert.equal(good.includes('{{'), false)
    assert.equal(good.includes(t.memoriaDir), true)
    assert.equal(good.includes('当前记忆索引（MEMORY.md）'), true)
    assert.equal(good.includes('dreaming'), true)
    assert.equal(good.includes('read` / `grep` / `glob`'), true)
    assert.equal(good.includes('还没有整理出记忆线索'), true)
    // 为空：安静省略索引，不显示任何异常告警
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), '  \n', 'utf8')
    const empty = buildMemorySection({ coreDir, core, memoriaDir: t.memoriaDir, rulesTemplate, hostNote: '' })
    assert.equal(empty.includes('⚠️'), false)
    assert.equal(empty.includes('异常'), false)
    assert.equal(empty.includes('为空'), false)
    assert.equal(empty.includes('当前记忆索引（MEMORY.md）\n'), false)
    // 缺失
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), '', 'utf8')
    const missing = buildMemorySection({ coreDir, core, memoriaDir: join(t.memoriaDir, 'nope'), rulesTemplate, hostNote: '' })
    assert.equal(missing.includes('⚠️'), false)
    assert.equal(missing.includes('异常'), false)
    assert.equal(missing.includes('缺失'), false)
    assert.equal(missing.includes('当前记忆索引（MEMORY.md）'), false)
    // 超限：只注入上限内内容，不显示“已截断/超过上限/请报告”等告警
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), Array.from({ length: 260 }, (_, i) => `- 第${i + 1}条线索`).join('\n'), 'utf8')
    const over = buildMemorySection({ coreDir, core, memoriaDir: t.memoriaDir, rulesTemplate, hostNote: '' })
    assert.equal(over.includes('⚠️'), false)
    assert.equal(over.includes('超过上限'), false)
    assert.equal(over.includes('已截断'), false)
    assert.equal(over.includes('请立即向用户报告'), false)
    assert.equal(over.includes('当前记忆索引（MEMORY.md）'), true)
    assert.equal(over.includes('第200条线索'), true)
    assert.equal(over.includes('第201条线索'), false)
    assert.throws(() => buildMemorySection({ coreDir, core, memoriaDir: t.memoriaDir, rulesTemplate: '  ', hostNote: '' }), /核心规则为空/)
  } finally {
    t.cleanup()
  }
})

test('用量汇总：从子代理会话的 assistant/message 汇总各 token，取最后模型', () => {
  const session = fakeSession({ events: [
    ev(1, 'assistant/message', { message: { source: { provider: 'p', model: 'm1' } }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 4, reasoningTokens: 7 } }),
    ev(2, 'assistant/message', { message: { source: { provider: 'p', model: 'm2' } }, usage: { inputTokens: 10, outputTokens: 5 } }),
  ] })
  const out = collectUsageFromSession(session)
  assert.deepEqual(out, { usage: { inputTokens: 110, outputTokens: 25, cacheReadTokens: 30, cacheWriteTokens: 4, reasoningTokens: 7 }, model: 'p/m2' })
  assert.equal(collectUsageFromSession(null).usage.inputTokens, 0)
})

test('用量事件流累计器：子代理 settle 后 live 会话已移除也能取到真实 token 与模型', async () => {
  const tracker = createUsageTracker()
  tracker.onEvent({ id: 'child-x' }, ev(1, 'assistant/message', { message: { source: { provider: 'p', model: 'm' } }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30 } }))
  tracker.onEvent({ id: 'child-x' }, ev(2, 'assistant/message', { message: { source: { provider: 'p', model: 'm' } }, usage: { inputTokens: 5, outputTokens: 6 } }))
  tracker.onEvent({ id: 'child-x' }, ev(3, 'tool/call', { name: 'read' }))
  assert.deepEqual(tracker.peek('child-x'), { usage: { inputTokens: 105, outputTokens: 26, cacheReadTokens: 30, cacheWriteTokens: 0, reasoningTokens: 0 }, model: 'p/m' })
  const ctx = {
    get(service) {
      if (service === 'subagents') {
        return {
          async startActivation(spec) {
            // 子代理跑完立刻从 live sessions 移除（模拟 settled/disposed）
            return { childId: 'child-x', name: 'agent-1', async dispose() {}, result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' }) }
          },
        }
      }
      return undefined // sessions/agents 查不到
    },
  }
  const runRole = createRoleRunner({ ctx, anchor: { id: 'a' }, models: {}, usageTracker: tracker })
  const out = await runRole('analyzer', 'x', { recordFile: 's.md' })
  assert.equal(out.ok, true)
  assert.deepEqual(out.usage, { inputTokens: 105, outputTokens: 26, cacheReadTokens: 30, cacheWriteTokens: 0, reasoningTokens: 0 })
  assert.equal(out.model, 'p/m')
  assert.equal(tracker.peek('child-x'), null) // take 之后清掉
  // 真实适配器用 onlyWatched：只累计本角色跟踪的子代理，不为无关会话（如主会话）永久堆内存
  const scoped = createUsageTracker({ onlyWatched: true })
  scoped.onEvent({ id: 'main-chat' }, ev(1, 'assistant/message', { message: { source: { provider: 'p', model: 'm' } }, usage: { inputTokens: 999, outputTokens: 99 } }))
  assert.equal(scoped.peek('main-chat'), null)
  scoped.watch('child-w')
  scoped.onEvent({ id: 'child-w' }, ev(1, 'assistant/message', { message: { source: { provider: 'p', model: 'mw' } }, usage: { inputTokens: 42, outputTokens: 7 } }))
  assert.deepEqual(scoped.peek('child-w'), { usage: { inputTokens: 42, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }, model: 'p/mw' })
  assert.deepEqual(scoped.take('child-w').usage, { inputTokens: 42, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })
  scoped.onEvent({ id: 'child-w' }, ev(2, 'assistant/message', { message: { source: { provider: 'p', model: 'mw' } }, usage: { inputTokens: 1, outputTokens: 1 } }))
  assert.equal(scoped.peek('child-w'), null)
})

test('用量兜底：全局事件未累计时，从启动时保留的子代理会话对象读回真实 token 与模型（夜间无会话锚点）', async () => {
  const tracker = createUsageTracker()
  const childSession = fakeSession({ id: 'child-y', events: [
    ev(1, 'assistant/message', { message: { source: { provider: 'deepseek-account', model: 'deepseek-flash' } }, usage: { inputTokens: 300, outputTokens: 50, cacheReadTokens: 120 } }),
  ] })
  const live = new Map([['child-y', childSession]])
  const ctx = {
    get(service) {
      if (service === 'subagents') {
        return {
          async startActivation() {
            return {
              childId: 'child-y',
              name: 'agent-2',
              async dispose() {
                // 模拟 settle 后子代理立刻从 live agents/sessions 表移除
                live.clear()
              },
              result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' }),
            }
          },
        }
      }
      if (service === 'agents') return { get: (id) => (live.has(id) ? { id, session: live.get(id) } : undefined) }
      if (service === 'sessions') return { get: (id) => live.get(id) }
      return undefined
    },
  }
  const runRole = createRoleRunner({ ctx, anchor: { id: 'anchor-night' }, models: {}, usageTracker: tracker })
  const out = await runRole('analyzer', 'x', { recordFile: 'night.md' })
  assert.equal(out.ok, true)
  assert.deepEqual(out.usage, { inputTokens: 300, outputTokens: 50, cacheReadTokens: 120, cacheWriteTokens: 0, reasoningTokens: 0 })
  assert.equal(out.model, 'deepseek-account/deepseek-flash')
})

test('role runner：按角色传模型配置、caller 交付、读回子代理用量；失败如实返回', async () => {
  const t = makeTemp('ams-role-')
  try {
    const calls = []
    const childSessions = new Map()
    const rolePrompts = createRolePromptRegistry()
    let registeredDuringStart = null
    const ctx = {
      get(service) {
        if (service === 'subagents') {
          return {
            async startActivation(spec) {
              calls.push(spec)
              registeredDuringStart = rolePrompts.peek(spec.childId)
              const childId = spec.childId ?? `child-${calls.length}`
              childSessions.set(childId, fakeSession({ id: childId, events: [
                ev(1, 'assistant/message', { message: { source: { provider: spec.agentOptions?.provider ?? 'p', model: spec.agentOptions?.model ?? 'parent-model' } }, usage: { inputTokens: 200, outputTokens: 40 } }),
              ] }))
              const failMode = spec.label.includes('batch 9')
              return {
                childId,
                name: 'agent-1',
                async dispose() {},
                result: Promise.resolve(failMode
                  ? { output: [], stopReason: 'error', diagnostic: 'Subagent failure (code: RATE_LIMIT; HTTP status: 429)' }
                  : { output: [{ type: 'text', text: '完成摘要' }], stopReason: 'completed' }),
              }
            },
          }
        }
        if (service === 'sessions') return { get: (id) => childSessions.get(id) }
        return undefined
      },
    }
    const anchor = { id: 'anchor-1' }
    const roleSessions = []
    const runRole = createRoleRunner({
      ctx, anchor, models: { analyzer: { provider: 'p', model: 'cheap', reasoning_effort: 'low', max_tokens: 1234 } }, rolePrompts,
      onRoleSession: (childId, meta) => roleSessions.push({ childId, role: meta.role, label: meta.label }),
    })
    const systemText = '# AMS analyzer（分析员）\n\n系统角色规则正文'
    const taskText = '本次任务：处理 s01.md'
    const ok = await runRole('analyzer', systemText, { recordFile: 's01.md', taskMessage: taskText })
    assert.equal(ok.ok, true)
    assert.equal(ok.output, '完成摘要')
    assert.equal(ok.model, 'p/cheap')
    assert.deepEqual(ok.usage, { inputTokens: 200, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })
    assert.equal(calls[0].provider, 'spawn')
    assert.equal(calls[0].parent, anchor)
    assert.equal(calls[0].delivery, 'caller')
    assert.equal(typeof calls[0].childId, 'string')
    assert.equal(registeredDuringStart, systemText)
    assert.deepEqual(roleSessions, [{ childId: calls[0].childId, role: 'analyzer', label: 'AMS analyzer s01.md' }])
    assert.deepEqual(calls[0].agentOptions, { provider: 'p', model: 'cheap', reasoningEffort: 'low', maxTokens: 1234 })
    assert.deepEqual(calls[0].prompt, [{ type: 'text', text: taskText }])
    assert.equal(rolePrompts.size(), 0)
    const failed = await runRole('organizer', '整理', { batchIndex: 9 })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /RATE_LIMIT/)
    assert.equal(failed.output, '')
    assert.match(calls[1].prompt[0].text, /系统指令/)
    assert.equal(rolePrompts.size(), 0)
    const noService = createRoleRunner({ ctx: { get: () => undefined }, anchor, models: {} })
    const missing = await noService('analyzer', 'x', {})
    assert.equal(missing.ok, false)
    assert.match(missing.error, /subagents 服务不可用/)
  } finally {
    t.cleanup()
  }
})

test('角色提示词注册表：子代理创建时挂角色规则并禁用 shell/代码工具，结束后释放；可按 Agent 查权限角色', () => {
  const registry = createRolePromptRegistry({ denyTools: core.SHELL_CODE_TOOL_DENY })
  registry.reserve('child-a', '角色规则正文', { role: 'dreaming-analyzer', restricted: true })
  const sections = []
  const effects = []
  const restrictCalls = []
  const restrictDisposed = []
  const agent = {
    id: 'agent-a',
    session: { id: 'child-a' },
    ctx: {
      effect(fn, label) {
        effects.push(label)
        return fn()
      },
      systemPrompt: {
        section(spec) {
          sections.push(spec)
          return () => sections.push({ disposed: true })
        },
      },
      tools: {
        restrict(filter) {
          restrictCalls.push(filter)
          return () => restrictDisposed.push(filter)
        },
      },
    },
  }
  assert.equal(registry.attach(agent), true)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'ams:role')
  assert.equal(sections[0].order, 1050)
  assert.equal(sections[0].text(), '角色规则正文')
  assert.equal(effects[0], 'ams.role-section()')
  assert.equal(restrictCalls.length, 1)
  for (const tool of ['pwsh', 'bash', 'run_code', 'cua_run_code']) assert.equal(restrictCalls[0].deny.includes(tool), true)
  assert.deepEqual(registry.policyFor(agent), { role: 'dreaming-analyzer', library: null, restricted: true })
  assert.equal(registry.policyFor({ id: 'other' }), null)
  assert.equal(registry.attach(agent), true)
  assert.equal(sections.length, 1)
  assert.equal(restrictCalls.length, 1)
  assert.equal(registry.release('child-a'), true)
  assert.equal(registry.peek('child-a'), null)
  assert.equal(registry.size(), 0)
  assert.equal(sections.at(-1).disposed, true)
  assert.equal(restrictDisposed.length, 1)
  assert.equal(registry.policyFor(agent), null)
  // lead 角色：restrict 用专门的 leadDenyTools（文件/shell/代码/再委派/记忆写入/dreaming 全禁）
  const leadRestrict = []
  const leadRegistry = createRolePromptRegistry({ denyTools: core.SHELL_CODE_TOOL_DENY, leadDenyTools: core.LEAD_DENY_TOOLS })
  leadRegistry.reserve('child-lead', 'lead 规则正文', { role: 'dreaming-lead', restricted: true })
  const leadAgent = {
    id: 'agent-lead',
    session: { id: 'child-lead' },
    ctx: {
      effect(fn) { return fn() },
      systemPrompt: { section: () => () => {} },
      tools: { restrict(filter) { leadRestrict.push(filter); return () => {} } },
    },
  }
  assert.equal(leadRegistry.attach(leadAgent), true)
  assert.equal(leadRestrict.length, 1)
  for (const tool of ['read', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'read_image', 'pwsh', 'run_code', 'cua_run_code', 'ams_write', 'dreaming', 'subagent', 'subagent_fork', 'send_message', 'list_agents', 'file_placement']) {
    assert.equal(leadRestrict[0].deny.includes(tool), true, `lead 应禁用 ${tool}`)
  }
  assert.deepEqual(leadRegistry.policyFor(leadAgent), { role: 'dreaming-lead', library: null, restricted: true })
  assert.equal(leadRegistry.release('child-lead'), true)
})

test('工具返回摘要：无待整理、部分失败、预算挡下都讲人话开头', () => {
  assert.equal(formatDreamingSummary({ result: 'no_pending', message: '没有待整理的新会话。' }), '没有待整理的新会话。')
  assert.match(formatDreamingSummary({ result: '失败', error: '预算闸挡下', failures: [{ file: 's1.md', reason: '未运行' }], reportFile: 'r.md' }), /❌ AMS Dreaming 失败/)
  const ok = formatDreamingSummary({ result: '部分失败', total: 3, success: 2, failed: 1, failures: [{ file: 's2.md', reason: '坏了' }], organizerDone: true, indexEntries: 4, memory: { lines: 10, bytes: 200, slimmed: true }, estimatedCost: 0.1, actualCost: 0.05, reportFile: 'r.md', notes: '1 份未成功，次夜同批重试。' })
  assert.match(ok, /Dreaming 部分失败：待整理 3 份，成功 2 份，失败 1 份/)
  assert.match(ok, /本轮触发瘦身/)
  assert.match(ok, /次夜同批重试/)
  const withLead = formatDreamingSummary({ ...ok, result: '成功', leadReport: { inputs_expected: 3, inputs_processed: 2, failures: [{ input: 's2.md', reason: '坏了' }], organized: true, index_entries: 4, changes: ['合并 a'] } })
  assert.match(withLead, /lead 汇报（模型）：期望 3 份，处理 2 份，失败 1 份；organizer 完成；_index\.md 4 条/)
})

test('loadCore 热重载：核心模块升级后再次加载能读到新导出（按内容哈希版本化加载）', () => {
  const t = makeTemp('ams-core-reload-')
  try {
    const libDir = join(t.dir, 'lib')
    mkdirSync(libDir, { recursive: true })
    mkdirSync(join(t.dir, 'bin'), { recursive: true })
    writeFileSync(join(t.dir, 'bin', 'wiki_checks.py'), '# harmless probe\n', 'utf8')
    const names = ['fsutil', 'memo', 'config', 'state', 'select', 'cost', 'git', 'wiki', 'report', 'policy', 'evidence', 'dreaming']
    for (const name of names) {
      writeFileSync(join(libDir, `${name}.mjs`), name === 'report' ? 'export const RELOAD_VERSION = 1\n' : 'export {}\n', 'utf8')
    }
    assert.equal(loadCore(t.dir).RELOAD_VERSION, 1)
    writeFileSync(join(libDir, 'report.mjs'), 'export const RELOAD_VERSION = 2\n', 'utf8')
    assert.equal(loadCore(t.dir).RELOAD_VERSION, 2)
  } finally {
    t.cleanup()
  }
})

test('loadCore 版本化缓存自带确定性 Python 正本：缓存目录里也能跑 lintWiki/lintNotes/sweepStubs', () => {
  const t = makeMemoria()
  try {
    const lint = core.lintWiki(t.memoriaDir)
    assert.equal(lint.ok, true, lint.problems.join('；'))
    assert.equal(core.lintNotes(t.memoriaDir).ok, true)
    assert.deepEqual(core.sweepStubs(t.memoriaDir), [])
  } finally {
    t.cleanup()
  }
})

test('Dreaming 发起：非主理宿主提示去主理处；手动与夜间共用同一运行锁，不会并发两轮', async () => {
  const calls = []
  const baseConfig = { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' }
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const makeCore = (dreamingHost = 'dsh') => ({
    loadSystemConfig: () => ({ config: { ...baseConfig, dreaming_host: dreamingHost }, warnings: [] }),
    loadHostConfig: () => ({ models: {}, labels: { user: '用户', assistant: '助手' } }),
    writeFailureReport: () => ({ file: 'report.md' }),
    async runDreaming(opts) { calls.push(opts); await gate; return { result: 'no_pending', message: '没有待整理的新会话。' } },
  })
  const anchor = { id: 'agent-1', status: 'idle', session: { header: { origin: 'main' } } }
  const mkCtx = () => ({
    get(service) {
      if (service === 'agents') return { get: (id) => (id === anchor.id ? anchor : undefined), list: () => [anchor] }
      return undefined
    },
  })
  const nonMaster = createDreamingTool({ ctx: mkCtx(), core: makeCore('other'), amsDir: 'ams', hostConfigFile: 'host.json', memoriaDir: 'mem' })
  assert.match(await nonMaster.tool.execute({}, { agent: anchor }), /当前主理宿主是 other/)
  assert.equal((await nonMaster.runDreamingNow({ trigger: 'nightly' })).result, '非主理宿主')
  assert.equal(nonMaster.isBusy(), false)

  const one = createDreamingTool({ ctx: mkCtx(), core: makeCore('dsh'), amsDir: 'ams', hostConfigFile: 'host.json', memoriaDir: 'mem' })
  const first = one.tool.execute({}, { agent: anchor })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(one.isBusy(), true)
  assert.match(await one.tool.execute({}, { agent: anchor }), /上一轮 Dreaming 还在运行中/)
  assert.equal((await one.runDreamingNow({ trigger: 'nightly' })).result, '失败')
  assert.equal(calls.length, 1)
  release()
  assert.match(await first, /没有待整理/)
  assert.equal(one.isBusy(), false)
})

test('Dreaming 锚点：没有在线会话时创建根 Agent（不标 subagent）并在结束后释放', async () => {
  const created = []
  const disposed = []
  const core = {
    loadSystemConfig: () => ({ config: { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: 'dsh' }, warnings: [] }),
    loadHostConfig: () => ({ models: {}, labels: { user: '用户', assistant: '助手' } }),
    writeFailureReport: () => ({ file: 'report.md' }),
    async runDreaming() { return { result: 'no_pending', message: '没有待整理的新会话。' } },
  }
  const ctx = {
    get(service) {
      if (service === 'agents') return {
        list: () => [],
        get: () => undefined,
        create: async (opts) => {
          created.push(opts)
          return { agent: { id: 'temp-anchor' }, dispose: async () => disposed.push('dispose') }
        },
      }
      return undefined
    },
  }
  const tool = createDreamingTool({
    ctx, core, amsDir: 'ams', hostConfigFile: 'host.json', memoriaDir: 'mem',
    onAnchorDisposed: (id) => disposed.push(`cleanup:${id}`),
  })
  assert.match(await tool.tool.execute({}, { agent: null }), /没有待整理/)
  assert.equal(created.length, 1)
  assert.equal(created[0].meta.origin, undefined)
  assert.deepEqual(disposed, ['dispose', 'cleanup:temp-anchor'])
})

test('注入兜底：MEMORY.md 丢失/为空时安静改用上一版可用索引，仍不显示任何异常提示', () => {
  const t = makeMemoria()
  try {
    const rulesTemplate = readFileSync(join(coreDir, 'rules', 'usage.md'), 'utf8')
    const healed = core.selfHealMemory(t.memoriaDir)
    assert.equal(healed.action, 'backed-up')
    writeFileSync(join(t.memoriaDir, 'MEMORY.md'), '  \n', 'utf8')
    const fromEmpty = buildMemorySection({ coreDir, core, memoriaDir: t.memoriaDir, rulesTemplate, hostNote: '' })
    assert.equal(fromEmpty.includes('当前记忆索引（MEMORY.md）'), true)
    assert.equal(fromEmpty.includes('还没有整理出记忆线索'), true)
    assert.equal(fromEmpty.includes('⚠️'), false)
    assert.equal(fromEmpty.includes('为空'), false)
    rmSync(join(t.memoriaDir, 'MEMORY.md'))
    const fromMissing = buildMemorySection({ coreDir, core, memoriaDir: t.memoriaDir, rulesTemplate, hostNote: '' })
    assert.equal(fromMissing.includes('还没有整理出记忆线索'), true)
    assert.equal(fromMissing.includes('⚠️'), false)
    assert.equal(fromMissing.includes('缺失'), false)
  } finally {
    t.cleanup()
  }
})

test('权限守门 tools.guard：普通会话记忆实例内只许写 Memory notes、实例外工作区放行；Dreaming/知识 wiki 角色按策略放行；apply_patch 多路径逐条检查；受限角色禁 shell/代码工具', () => {
  const t = makeMemoria()
  try {
    const memoriaDir = t.memoriaDir
    const ctx = { get: (service) => (service === 'workingDirectory' ? { get: () => memoriaDir } : undefined) }
    const mainAgent = { id: 'main-1', session: { id: 'main-1', header: { cwd: memoriaDir }, snapshotEvents: () => [] } }
    const dreamAgent = { id: 'dream-1', session: { id: 'dream-1', header: { cwd: memoriaDir }, snapshotEvents: () => [] } }
    const rolePrompts = {
      policyFor: (agent) => {
        if (agent && agent.id === 'dream-1') return { role: 'dreaming-analyzer', library: null, restricted: true }
        if (agent && agent.id === 'lead-1') return { role: 'dreaming-lead', library: null, restricted: true }
        return null
      },
    }
    const knowledgeRoles = new Map()
    const guard = createMemoryGuard({ core, memoriaDir, ctx, rolePrompts, knowledgeRoles })
    // 普通主会话：只能写 Memory notes
    assert.equal(guard({ name: 'write', agent: mainAgent, arguments: { file_path: join(memoriaDir, 'Memory notes', 'a.md') } }), undefined)
    assert.equal(guard({ name: 'edit', agent: mainAgent, arguments: { file_path: 'Memory notes/a.md' } }), undefined)
    assert.match(guard({ name: 'write', agent: mainAgent, arguments: { file_path: join(memoriaDir, 'Memory wiki', 'a.md') } }), /AMS 权限拒绝/)
    assert.match(guard({ name: 'write', agent: mainAgent, arguments: { file_path: 'Memory wiki/a.md' } }), /AMS 权限拒绝/)
    assert.match(guard({ name: 'write', agent: mainAgent, arguments: { file_path: join(memoriaDir, 'MEMORY.md') } }), /AMS 权限拒绝/)
    assert.match(guard({ name: 'write', agent: mainAgent, arguments: { file_path: join(memoriaDir, 'Raw materials', 'x.md') } }), /AMS 权限拒绝/)
    assert.equal(guard({ name: 'write', agent: mainAgent, arguments: { file_path: join(memoriaDir, '..', 'outside.md') } }), undefined)
    assert.equal(guard({ name: 'write', agent: mainAgent, arguments: { file_path: join(memoriaDir, '..', 'workspace', 'project.js') } }), undefined)
    assert.match(guard({ name: 'edit', agent: mainAgent, arguments: { file_path: join(memoriaDir, 'Memory notes', '..', 'Memory wiki', 'a.md') } }), /AMS 权限拒绝/)
    // apply_patch：多个目标路径任一越权即整次拒绝
    const mixedPatch = `*** Begin Patch\n*** Update File: Memory notes/a.md\n@@\n-x\n+y\n*** Add File: Memory wiki/b.md\n+内容\n*** End Patch`
    assert.match(guard({ name: 'apply_patch', agent: mainAgent, arguments: { input: mixedPatch } }), /AMS 权限拒绝/)
    const notesPatch = `*** Begin Patch\n*** Add File: Memory notes/新笔记.md\n+内容\n*** Update File: Memory notes/旧笔记.md\n@@\n-a\n+b\n*** End Patch`
    assert.equal(guard({ name: 'apply_patch', agent: mainAgent, arguments: { input: notesPatch } }), undefined)
    // 普通主会话的 shell 残留限制不在本守门（文档明示）；受限角色一律拒绝
    assert.equal(guard({ name: 'pwsh', agent: mainAgent, arguments: {} }), undefined)
    // Dreaming analyzer：只写 notes，不可写 wiki/索引/MEMORY.md，禁 shell/代码工具
    assert.equal(guard({ name: 'write', agent: dreamAgent, arguments: { file_path: join(memoriaDir, 'Memory notes', 'a.md') } }), undefined)
    assert.match(guard({ name: 'write', agent: dreamAgent, arguments: { file_path: join(memoriaDir, 'Memory wiki', 'a.md') } }), /AMS 权限拒绝/)
    assert.match(guard({ name: 'write', agent: dreamAgent, arguments: { file_path: join(memoriaDir, 'MEMORY.md') } }), /AMS 权限拒绝/)
    assert.match(guard({ name: 'pwsh', agent: dreamAgent, arguments: {} }), /受限角色 dreaming-analyzer 禁止使用 shell\/代码工具 pwsh/)
    assert.match(guard({ name: 'cua_run_code', agent: dreamAgent, arguments: {} }), /受限角色 dreaming-analyzer 禁止/)
    assert.match(guard({ name: 'write', agent: dreamAgent, arguments: { file_path: join(memoriaDir, '..', 'workspace', 'project.js') } }), /受限角色 dreaming-analyzer 只允许写记忆实例内/)
    // Dreaming lead：只编排，不读记录、不改记忆、不能再委派或调 dreaming；文件/shell/记忆工具全部拒绝
    const leadAgent = { id: 'lead-1', session: { id: 'lead-1', header: { cwd: memoriaDir }, snapshotEvents: () => [] } }
    for (const tool of ['read', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'read_image', 'pwsh', 'run_code', 'cua_run_code', 'ams_write', 'dreaming', 'subagent', 'subagent_fork', 'send_message', 'list_agents', 'file_placement']) {
      assert.match(guard({ name: tool, agent: leadAgent, arguments: { file_path: join(memoriaDir, 'Memory notes', 'x.md') } }), /受限角色 dreaming-lead 禁止使用工具/, `lead 应被拒绝 ${tool}`)
    }
    // 知识 wiki 建库角色：从子代理任务提示词的机械标记识别
    const kbAgent = {
      id: 'kb-1',
      session: {
        id: 'kb-1',
        header: { cwd: memoriaDir },
        snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'text', text: 'AMS角色：extractor；知识库：法律库\n请抽取本批资料' }] } }],
      },
    }
    // 知识 wiki 建库角色禁用内置 write/edit/apply_patch，必须走专用 ams_write（写完读回校验最多三轮）
    assert.match(guard({ name: 'write', agent: kbAgent, arguments: { file_path: join(memoriaDir, 'Memory wiki', '法律库', '合同.md') } }), /ams_write/)
    assert.match(guard({ name: 'edit', agent: kbAgent, arguments: { file_path: join(memoriaDir, 'Memory wiki', '法律库', '合同.md') } }), /ams_write/)
    assert.match(guard({ name: 'apply_patch', agent: kbAgent, arguments: { input: '*** Begin Patch\n*** Update File: Memory wiki/法律库/合同.md\n@@\n-a\n+b\n*** End Patch' } }), /ams_write/)
    assert.match(guard({ name: 'write', agent: kbAgent, arguments: { file_path: join(memoriaDir, 'Memory wiki', '法律库', 'schema.md') } }), /只读/)
    assert.match(guard({ name: 'write', agent: kbAgent, arguments: { file_path: join(memoriaDir, 'Memory wiki', '其他库', 'a.md') } }), /AMS 权限拒绝/)
    assert.match(guard({ name: 'write', agent: kbAgent, arguments: { file_path: join(memoriaDir, 'Memory wiki', '_index.md') } }), /AMS 权限拒绝/)
    assert.match(guard({ name: 'bash', agent: kbAgent, arguments: {} }), /受限角色 knowledge-extractor 禁止/)
    assert.equal(knowledgeRoles.get('kb-1').role, 'knowledge-extractor')
    // 已识别受限角色挂 tools.restrict
    const restrictCalls = []
    const kbWithTools = { ...kbAgent, ctx: { tools: { restrict(filter) { restrictCalls.push(filter); return () => {} } } } }
    const dispose = restrictSubagentTools({ agent: kbWithTools, ctx, core, knowledgeRoles })
    assert.equal(typeof dispose, 'function')
    assert.equal(restrictCalls.length, 1)
    assert.equal(restrictCalls[0].deny.includes('pwsh'), true)
    // apply_patch 路径提取
    const targets = extractWriteTargets('apply_patch', { input: '*** Begin Patch\n*** Update File: Memory notes/a.md\n*** Move to: Memory wiki/b.md\n*** Delete File: X.md\n*** End Patch' }, memoriaDir)
    assert.deepEqual(targets, [join(memoriaDir, 'Memory notes', 'a.md'), join(memoriaDir, 'Memory wiki', 'b.md'), join(memoriaDir, 'X.md')])
  } finally {
    t.cleanup()
  }
})

test('知识 wiki 写入工具 ams_write：只允许建库角色写权限内页面，写完立即读回校验（最多 3 轮），失败如实返回', async () => {
  const t = makeMemoria()
  try {
    const memoriaDir = t.memoriaDir
    mkdirSync(join(memoriaDir, 'Memory wiki', '法律库'), { recursive: true })
    writeFileSync(join(memoriaDir, 'Memory wiki', '法律库', 'schema.md'), '# schema\n', 'utf8')
    const knowledgeRoles = new Map([['kb-1', { role: 'knowledge-extractor', library: '法律库' }]])
    const rolePrompts = { policyFor: () => null }
    const ctx = { get: (service) => (service === 'workingDirectory' ? { get: () => memoriaDir } : undefined) }
    const tool = createKnowledgeWriteTool({ ctx, core, memoriaDir, rolePrompts, knowledgeRoles })
    const kbAgent = { id: 'kb-1', session: { id: 'kb-1', header: { cwd: memoriaDir }, snapshotEvents: () => [] } }
    const mainAgent = { id: 'main-1', session: { id: 'main-1', header: { cwd: memoriaDir }, snapshotEvents: () => [] } }
    // 普通会话不可用
    assert.match(await tool.execute({ path: join(memoriaDir, 'Memory notes', 'a.md'), content: 'x' }, { agent: mainAgent }), /只允许知识 wiki 建库角色/)
    // 本库页面：原子写入并立即读回校验通过
    const target = join(memoriaDir, 'Memory wiki', '法律库', '合同.md')
    const ok = await tool.execute({ path: target, content: '# 合同\n\n事实\n' }, { agent: kbAgent })
    assert.match(ok, /已写入并读回校验通过（第 1 轮）/)
    assert.equal(readFileSync(target, 'utf8'), '# 合同\n\n事实\n')
    // 相对路径按会话工作目录解析
    const rel = await tool.execute({ path: join('Memory wiki', '法律库', '相对.md'), content: '相对内容\n' }, { agent: kbAgent })
    assert.match(rel, /已写入并读回校验通过/)
    assert.equal(readFileSync(join(memoriaDir, 'Memory wiki', '法律库', '相对.md'), 'utf8'), '相对内容\n')
    // 越权：schema 只读、其他库拒绝、实例外拒绝、缺参/非字符串拒绝
    assert.match(await tool.execute({ path: join(memoriaDir, 'Memory wiki', '法律库', 'schema.md'), content: '坏' }, { agent: kbAgent }), /AMS 权限拒绝/)
    assert.match(await tool.execute({ path: join(memoriaDir, 'Memory wiki', '其他库', 'a.md'), content: 'x' }, { agent: kbAgent }), /AMS 权限拒绝/)
    assert.match(await tool.execute({ path: join(memoriaDir, '..', 'outside.md'), content: 'x' }, { agent: kbAgent }), /AMS 权限拒绝/)
    assert.match(await tool.execute({ path: '', content: 'x' }, { agent: kbAgent }), /缺少 path/)
    assert.match(await tool.execute({ path: target, content: 123 }, { agent: kbAgent }), /content 必须是字符串/)
  } finally {
    t.cleanup()
  }
})
