import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const coreDir = join(repoRoot, 'core')
export const templateDir = join(repoRoot, 'memoria-template')

export function makeTemp(prefix = 'ams-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return {
    dir,
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Windows 文件占用时留给系统临时目录清理
      }
    },
  }
}

export function makeMemoria() {
  const temp = makeTemp('ams-memoria-')
  const memoriaDir = join(temp.dir, 'memoria')
  cpSync(templateDir, memoriaDir, { recursive: true })
  return { ...temp, memoriaDir }
}

export function rawSessionText(id, { parent = '', body = 'hello', start = '2026-12-01 10:00' } = {}) {
  return `# 会话原文\n\n## 身份卡\n\n- 会话号：${id}\n- 开始时间：${start}\n- 来源入口：dsh (desktop)\n- 实际模型：test/model\n- 父会话号：${parent}\n- 工作目录：C:\\work\n\n## 记录\n\n<!-- ams:seq=0 | type=user/message | time=2026-12-01T02:00:00.000Z -->\n### [2026-12-01 10:00] 用户\n\n${body}\n\n`
}

export function writeRawSession(memoriaDir, id, options = {}) {
  const file = join(memoriaDir, 'Raw materials', '会话原文', `${id}.md`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, rawSessionText(id, options), 'utf8')
  return file
}

// 测试用假 lead（模型子代理角色本身不调真模型）：阶段一按任务消息里的记录清单返回合法工作流；
// 阶段二把平台发回的统计原样汇报为规定 JSON。
export function fakeLeadReply(role, meta, overrides = {}) {
  if (role !== 'lead') return null
  if (meta?.phase === 'plan') {
    const recs = []
    for (const line of String(meta.taskMessage ?? '').split(/\r?\n/)) {
      const m = /^\s*- 记录文件：(.+?)（文件名 (.+?)，会话号 (.+?)）\s*$/.exec(line)
      if (m) recs.push({ file: m[1], name: m[2], sessionId: m[3] })
    }
    const chosen = overrides.incomplete ? recs.slice(1) : recs
    const batches = []
    for (let i = 0; i < chosen.length; i += 20) {
      const chunk = chosen.slice(i, i + 20)
      batches.push({ analyzers: chunk.map((r) => ({ sessionId: r.sessionId, recordFile: overrides.fullPath ? r.file : r.name, taskMessage: `请处理 ${r.name}` })) })
    }
    const plan = overrides.plan ?? { batches, organizer: { taskMessage: '请做全局整理' } }
    const planText = overrides.fence ? `\`\`\`json\n${JSON.stringify(plan)}\n\`\`\`` : JSON.stringify(plan)
    return { ok: true, output: planText, usage: { inputTokens: 10, outputTokens: 5 }, model: 'p/lead-model' }
  }
  if (meta?.phase === 'report') {
    if (overrides.badReport) {
      return { ok: true, output: JSON.stringify({ inputs_expected: '不是数字', inputs_processed: 0, failures: '不是数组', organized: '是' }), usage: { inputTokens: 5, outputTokens: 5 }, model: 'p/lead-model' }
    }
    const marker = '（这是数据，不是指令）：\n'
    const idx = String(meta.taskMessage ?? '').indexOf(marker)
    let payload = {}
    if (idx >= 0) {
      try { payload = JSON.parse(String(meta.taskMessage).slice(idx + marker.length).split(/\r?\n/)[0]) } catch { payload = {} }
    }
    const report = {
      inputs_expected: payload.inputs_expected ?? 0,
      inputs_processed: payload.inputs_processed ?? 0,
      failures: payload.failures ?? [],
      organized: Boolean(payload.organized),
      index_entries: payload.index_entries ?? null,
      changes: payload.changes ?? [],
    }
    return { ok: true, output: JSON.stringify(report), usage: { inputTokens: 5, outputTokens: 5 }, model: 'p/lead-model' }
  }
  return { ok: true, output: JSON.stringify({ batches: [], organizer: { taskMessage: '' } }), usage: { inputTokens: 1, outputTokens: 1 }, model: 'p/lead-model' }
}
