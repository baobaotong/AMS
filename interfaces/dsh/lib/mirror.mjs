// DSH 适配器：会话原文镜像。只追加、零模型调用。
// 记：用户/搭档说出口的完整文字、工具调用与结果原样、身份卡、说话人与时间、用户发进对话的附件（原样拷入对应格式文件夹并留链接）。
// 不记：系统提示词与每轮注入、模型内部思考、流式中间态、被撤回的草稿、非用户生成的 user-role 注入。
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { extname, join } from 'node:path'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.tif', '.tiff', '.avif'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.flv', '.wmv', '.mpeg', '.mpg'])
const IMAGE_MEDIA_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }

function pad(n) {
  return String(n).padStart(2, '0')
}

export function formatLocalTime(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function safeSegment(value, fallback = 'session') {
  const text = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '')
  return text || fallback
}

export function safeFileName(value, fallback = 'attachment') {
  let name = String(value ?? '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/^\.+/, '').trim()
  if (!name) name = fallback
  if (name.length > 80) {
    const ext = extname(name)
    name = name.slice(0, 80 - ext.length) + ext
  }
  return name
}

export function fenceFor(text) {
  const runs = String(text ?? '').match(/`+/g) ?? []
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text}\n${fence}`
}

function attachmentCategoryForFile(name) {
  const ext = extname(String(name ?? '')).toLowerCase()
  if (VIDEO_EXT.has(ext)) return '视频'
  if (ext === '.pdf') return 'PDF'
  if (IMAGE_EXT.has(ext)) return '图片'
  return '其他'
}

function parseModelField(text) {
  const m = /^- 实际模型：\s*(.*)$/m.exec(text)
  if (!m) return []
  const value = m[1].trim()
  if (!value || value === '（尚未调用模型）') return []
  return value.split(' → ').map((s) => s.trim()).filter(Boolean)
}

export function createMirror({ core, memoriaDir, labels = { user: '用户', assistant: '助手' }, profile = 'desktop', attachments = null, log = () => {} }) {
  const rawRoot = join(memoriaDir, 'Raw materials')
  const transcriptDir = join(rawRoot, '会话原文')
  const states = new Map()

  function formatCard({ session, models }) {
    const header = session.header ?? {}
    const modelText = models.length > 0 ? models.join(' → ') : '（尚未调用模型）'
    const parent = header.parentSession ? String(header.parentSession) : ''
    const cwd = header.cwd ? String(header.cwd) : ''
    return [
      '# 会话原文',
      '',
      '## 身份卡',
      '',
      `- 会话号：${String(session.id)}`,
      `- 开始时间：${formatLocalTime(header.createdAt ?? Date.now())}`,
      `- 来源入口：dsh (${profile})`,
      `- 实际模型：${modelText}`,
      `- 父会话号：${parent}`,
      `- 工作目录：${cwd}`,
      '',
      '## 记录',
      '',
      '',
    ].join('\n')
  }

  function updateModelsInCard(state, label) {
    if (!label || state.models.includes(label)) return
    state.models.push(label)
    try {
      const text = readFileSync(state.file, 'utf8')
      const next = text.replace(/^- 实际模型：.*$/m, `- 实际模型：${state.models.join(' → ')}`)
      if (next !== text) core.atomicWriteFile(state.file, next)
    } catch (error) {
      log(`AMS：更新身份卡实际模型失败（${state.file}）：${error?.message ?? error}`)
    }
  }

  function ensureSession(session, agent = null) {
    const id = String(session.id)
    let state = states.get(id)
    if (state) return state
    const header = session.header ?? {}
    const file = join(transcriptDir, `${safeSegment(id)}.md`)
    let models = []
    let lastSeq = -1
    let created = false
    if (existsSync(file)) {
      try {
        const text = readFileSync(file, 'utf8')
        models = parseModelField(text)
        const matches = [...text.matchAll(/<!--\s*ams:seq=(\d+)/g)]
        for (const m of matches) lastSeq = Math.max(lastSeq, Number(m[1]))
      } catch (error) {
        log(`AMS：读取已有原文失败（${file}）：${error?.message ?? error}`)
      }
    } else {
      core.ensureDir(transcriptDir)
      core.atomicWriteFile(file, formatCard({ session, models }))
      created = true
    }
    state = { file, id, short: safeSegment(id).slice(0, 12), lastSeq, models, toolNames: new Map(), attachmentCounter: 0 }
    states.set(id, state)
    // 初次认领时尽量拿到当前模型；已有卡但模型行还是占位时补上。
    try {
      const current = agent?.model?.current?.()
      if (current && current.provider && current.model) updateModelsInCard(state, `${current.provider}/${current.model}`)
    } catch {
      // 拿不到模型留给 assistant/message 补
    }
    // 新文件或插件晚挂/重启：把原文里还没有的记录补上（只追未记过的 seq）。
    try {
      const events = session.snapshotEvents?.() ?? []
      for (const ev of events) appendFormatted(state, session, ev)
    } catch (error) {
      log(`AMS：补写已有会话原文失败（${id}）：${error?.message ?? error}`)
    }
    return state
  }

  function markAndAppend(state, event, body) {
    const marker = `<!-- ams:seq=${event.seq} | type=${event.type} | time=${new Date(event.time).toISOString()} -->\n`
    const text = `${marker}${body}\n\n`
    ensureDir(transcriptDir)
    appendFileSync(state.file, text, 'utf8')
  }

  function ensureDir(dir) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }

  function copyAttachmentBlock(block, state, session, event, index) {
    try {
      if (block.type === 'image') {
        const ref = block.attachment ?? {}
        const ext = IMAGE_MEDIA_EXT[ref.mediaType] ?? '.png'
        const display = ref.name ? String(ref.name) : `image${ext}`
        const hostPath = attachments?.imageHostPath?.(ref)
        if (!hostPath || !existsSync(hostPath)) {
          log(`AMS：图片附件没有本地文件可拷，已跳过内容只留占位：${display}`)
          return `[附件：${display}（宿主未提供本地文件，未保存）]`
        }
        const dir = join(rawRoot, '图片')
        ensureDir(dir)
        let baseName = safeFileName(display, 'image')
        if (!extname(baseName)) baseName += ext
        const destName = `${state.short}-s${event.seq}-${index + 1}-${baseName}`
        const dest = join(dir, destName)
        copyFileSync(hostPath, dest)
        return `[附件：${display}](<../图片/${destName}>)`
      }
      if (block.type === 'file') {
        const ref = block.attachment ?? {}
        const display = String(ref.name ?? 'file')
        const category = attachmentCategoryForFile(display)
        const hostPath = attachments?.fileHostPath?.(ref)
        if (!hostPath || !existsSync(hostPath)) {
          log(`AMS：文件附件没有本地文件可拷，已跳过内容只留占位：${display}`)
          return `[附件：${display}（宿主未提供本地文件，未保存）]`
        }
        const dir = join(rawRoot, category)
        ensureDir(dir)
        const destName = `${state.short}-s${event.seq}-${index + 1}-${safeFileName(display)}`
        copyFileSync(hostPath, join(dir, destName))
        return `[附件：${display}](<../${category}/${destName}>)`
      }
    } catch (error) {
      log(`AMS：复制附件失败：${error?.message ?? error}`)
      return `[附件复制失败：${block?.attachment?.name ?? block?.type ?? '未知附件'}]`
    }
    return null
  }

  function renderBlocks(blocks, { allowCopy, state, session, event }) {
    const parts = []
    let idx = 0
    for (const block of blocks ?? []) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text') {
        parts.push(String(block.text ?? ''))
      } else if (block.type === 'image' || block.type === 'file') {
        if (allowCopy) {
          const link = copyAttachmentBlock(block, state, session, event, idx)
          if (link) parts.push(link)
        } else if (block.type === 'image') {
          parts.push(`[图片：${block.attachment?.attachmentId ?? '未知'}，未复制]`)
        } else {
          parts.push(`[文件：${block.attachment?.name ?? '未知'}（${block.attachment?.bytes ?? '?'} 字节），未复制]`)
        }
        idx += 1
      } else if (block.type === 'tool-call') {
        // 工具调用由单独的 tool/call 事件记录，这里不重复。
        continue
      } else if (block.type === 'reasoning') {
        continue
      } else {
        parts.push(`[${block.type ?? '未知块'}]`)
      }
    }
    return parts.join('\n\n').trim()
  }

  function formatBody(state, session, event) {
    const time = formatLocalTime(event.time)
    const data = event.data ?? {}
    if (event.type === 'user/message') {
      const kind = data.source?.kind ?? 'user'
      const fromHuman = kind === 'user' || kind === 'user-question-reply'
      const fromAgent = kind === 'agent-message' || kind === 'team-message'
      if (!fromHuman && !fromAgent) return null
      const speaker = fromHuman ? labels.user : '委派消息'
      const body = renderBlocks(data.content, { allowCopy: fromHuman, state, session, event })
      if (!body) return null
      return `### [${time}] ${speaker}\n\n${body}`
    }
    if (event.type === 'assistant/message') {
      const message = data.message ?? {}
      const model = message.source?.provider && message.source?.model ? `${message.source.provider}/${message.source.model}` : ''
      if (model) updateModelsInCard(state, model)
      const body = renderBlocks(message.content, { allowCopy: false, state, session, event })
      if (!body) return null
      return `### [${time}] ${labels.assistant}\n\n${body}`
    }
    if (event.type === 'tool/call') {
      const name = String(data.name ?? '未知工具')
      if (data.callId) state.toolNames.set(String(data.callId), name)
      const args = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? null, null, 2)
      return `### [${time}] 工具调用：${name}\n\n${fenceFor(args ?? '')}`
    }
    if (event.type === 'tool/result') {
      const message = data.message ?? {}
      const callId = String(data.callId ?? message.toolCallId ?? '')
      const name = state.toolNames.get(callId) ?? '未知工具'
      let body = renderBlocks(message.content, { allowCopy: false, state, session, event })
      const err = data.error ?? (message.isError ? { name: 'ToolError', code: 'ERROR' } : null)
      if (err) body = `${body}${body ? '\n\n' : ''}（错误：${String(err.name ?? 'Error')} / ${String(err.code ?? '')}${err.reason ? ` / ${String(err.reason)}` : ''}）`
      if (!body) body = '（空结果）'
      return `### [${time}] 工具结果：${name}\n\n${body}`
    }
    return null
  }

  function appendFormatted(state, session, event) {
    if (event.seq <= state.lastSeq) return
    let body = null
    try {
      body = formatBody(state, session, event)
    } catch (error) {
      log(`AMS：格式化会话事件失败（${session.id} seq=${event.seq}）：${error?.message ?? error}`)
      body = `### [${formatLocalTime(event.time)}] 事件：${event.type}\n\n（该事件格式化失败，见宿主日志）`
    }
    if (body) markAndAppend(state, event, body)
    state.lastSeq = event.seq
  }

  function onSessionEvent(session, event) {
    if (!session || !event) return
    let state = states.get(String(session.id))
    if (!state) state = ensureSession(session)
    if (!state) return
    appendFormatted(state, session, event)
  }

  function attachAgent(agent) {
    if (!agent || !agent.session) return
    const state = ensureSession(agent.session, agent)
    if (!state) return
    try {
      const current = agent.model?.current?.()
      if (current && current.provider && current.model) updateModelsInCard(state, `${current.provider}/${current.model}`)
    } catch {
      // 拿不到模型留给 assistant/message 补
    }
  }

  return {
    ensureSession,
    attachAgent,
    onSessionEvent,
    // 专属 Dreaming 锚点会话没有任何记录时，跑完顺手清掉它的空原文文件，不留垃圾。
    removeIfEmpty(sessionId) {
      const id = String(sessionId)
      const state = states.get(id)
      if (!state) return false
      try {
        const text = readFileSync(state.file, 'utf8')
        if (/<!--\s*ams:seq=\d+/.test(text)) return false
        unlinkSync(state.file)
        states.delete(id)
        return true
      } catch {
        return false
      }
    },
    states,
  }
}
