import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import {
  LEAD_DENY_TOOLS,
  SHELL_CODE_TOOL_DENY,
  createWritePolicy,
  isValidLibraryName,
  parseKnowledgeRoleMarker,
} from '../lib/policy.mjs'

const ROOT = 'C:\\ams-policy-root\\memoria'

function ok(policy, rel) {
  const verdict = policy.checkPath(resolve(ROOT, rel))
  assert.equal(verdict.allowed, true, `${policy.role}: 应该允许 ${rel}（${verdict.reason}）`)
}

function denied(policy, rel) {
  const verdict = policy.checkPath(resolve(ROOT, rel))
  assert.equal(verdict.allowed, false, `${policy.role}: 应该拒绝 ${rel}`)
  assert.equal(verdict.reason.length > 0, true)
}

test('权限纯策略：普通会话在记忆实例内只能写 Memory notes（穿越/其余记忆路径拒绝；实例外工作区文件不归记忆守门管）', () => {
  const p = createWritePolicy({ memoriaDir: ROOT, role: 'session' })
  ok(p, 'Memory notes\\主题\\新规则.md')
  ok(p, 'Memory notes/NOTES.md')
  denied(p, 'Memory wiki/a.md')
  denied(p, 'Memory wiki/_index.md')
  denied(p, 'MEMORY.md')
  denied(p, 'Raw materials/会话原文/s.md')
  denied(p, 'Dreaming/state.json')
  denied(p, 'config.json')
  denied(p, 'Memory notes/../Memory wiki/a.md')
  denied(p, 'Memory notes/../MEMORY.md')
  denied(p, 'Memory notesX/a.md')
  assert.equal(p.checkPath('').allowed, false)
  assert.equal(p.checkPath('Memory notes/a\0.md').allowed, false)
  const outside = join('C:\\other-place', 'MEMORY.md')
  assert.equal(p.checkPath(outside).allowed, true)
  assert.equal(p.checkPath(resolve(ROOT, 'Memory notes/../../workspace/project.js')).allowed, true)
  assert.throws(() => createWritePolicy({ memoriaDir: ROOT, role: 'admin' }), /未知权限角色/)
})

test('权限纯策略：Dreaming analyzer / organizer 各自动作范围（原文、配置、Dreaming 永远不可写）', () => {
  const analyzer = createWritePolicy({ memoriaDir: ROOT, role: 'dreaming-analyzer' })
  ok(analyzer, 'Memory notes/a.md')
  ok(analyzer, 'Memory notes/主题/b.md')
  denied(analyzer, 'Memory wiki/page.md')
  denied(analyzer, 'Memory wiki/_index.md')
  denied(analyzer, 'Memory wiki/库/page.md')
  denied(analyzer, 'MEMORY.md')
  denied(analyzer, 'Raw materials/会话原文/s.md')
  denied(analyzer, 'Raw materials/图片/a.png')
  denied(analyzer, 'Dreaming/state.json')
  denied(analyzer, 'config.json')
  denied(analyzer, '../outside.md')

  const organizer = createWritePolicy({ memoriaDir: ROOT, role: 'dreaming-organizer' })
  ok(organizer, 'Memory notes/a.md')
  ok(organizer, 'Memory wiki/page.md')
  ok(organizer, 'Memory wiki/_index.md')
  ok(organizer, 'MEMORY.md')
  denied(organizer, 'Raw materials/会话原文/s.md')
  denied(organizer, 'Dreaming/state.json')
  denied(organizer, 'config.json')
  denied(organizer, 'Memory notes/../Raw materials/会话原文/s.md')
})

test('权限纯策略：知识 wiki 建库角色只写本库页面（schema 只读；organizer 另可根索引与手册）', () => {
  for (const role of ['knowledge-extractor', 'knowledge-resolver', 'knowledge-analyzer']) {
    const p = createWritePolicy({ memoriaDir: ROOT, role, library: '法律库' })
    ok(p, 'Memory wiki/法律库/合同.md')
    ok(p, 'Memory wiki/法律库/子目录/合同.md')
    denied(p, 'Memory wiki/法律库/schema.md')
    denied(p, 'Memory wiki/_index.md')
    denied(p, 'Memory wiki/其他库/a.md')
    denied(p, 'Memory wiki/经验页.md')
    denied(p, 'Memory notes/a.md')
    denied(p, 'MEMORY.md')
    denied(p, 'Raw materials/会话原文/s.md')
    denied(p, 'Dreaming/knowledge-builds/法律库.json')
    denied(p, 'Memory wiki/法律库/../其他库/a.md')
  }
  const organizer = createWritePolicy({ memoriaDir: ROOT, role: 'knowledge-organizer', library: '法律库' })
  ok(organizer, 'Memory wiki/法律库/合同.md')
  ok(organizer, 'Memory wiki/法律库/检索手册.md')
  ok(organizer, 'Memory wiki/_index.md')
  denied(organizer, 'Memory wiki/法律库/schema.md')
  denied(organizer, 'Memory wiki/经验页.md')
  denied(organizer, 'Memory wiki/其他库/a.md')
  denied(organizer, 'Memory notes/a.md')
  denied(organizer, 'MEMORY.md')
  assert.throws(() => createWritePolicy({ memoriaDir: ROOT, role: 'knowledge-extractor' }), /缺少合法库名/)
  assert.throws(() => createWritePolicy({ memoriaDir: ROOT, role: 'knowledge-extractor', library: '../越界' }), /缺少合法库名/)
})

test('权限辅助：库名校验、知识 wiki 角色机械标记、受限角色禁用 shell/代码工具清单', () => {
  assert.equal(isValidLibraryName('法律库'), true)
  assert.equal(isValidLibraryName('law_v1.2-甲'), true)
  assert.equal(isValidLibraryName('../越界'), false)
  assert.equal(isValidLibraryName('a/b'), false)
  assert.equal(isValidLibraryName(''), false)
  assert.deepEqual(parseKnowledgeRoleMarker('开头\nAMS角色：extractor；知识库：法律库\n后续'), { role: 'knowledge-extractor', library: '法律库' })
  assert.deepEqual(parseKnowledgeRoleMarker('AMS 角色: resolver, 知识库: 医学库'), { role: 'knowledge-resolver', library: '医学库' })
  assert.deepEqual(parseKnowledgeRoleMarker('AMS角色：organizer；知识库：法律库'), { role: 'knowledge-organizer', library: '法律库' })
  assert.equal(parseKnowledgeRoleMarker('你是分析员，没有标记'), null)
  assert.equal(parseKnowledgeRoleMarker('AMS角色：admin；知识库：法律库'), null)
  assert.equal(parseKnowledgeRoleMarker('AMS角色：extractor；知识库：../越界'), null)
  for (const tool of ['pwsh', 'bash', 'run_code', 'cua_run_code', 'execute_command']) {
    assert.equal(SHELL_CODE_TOOL_DENY.includes(tool), true, `应禁用 ${tool}`)
  }
  for (const tool of ['read', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'read_image', 'ams_write', 'dreaming', 'subagent', 'subagent_fork', 'send_message', 'list_agents', 'file_placement', 'pwsh']) {
    assert.equal(LEAD_DENY_TOOLS.includes(tool), true, `lead 应禁用 ${tool}`)
  }
  const lead = createWritePolicy({ memoriaDir: ROOT, role: 'dreaming-lead' })
  denied(lead, 'Memory notes/a.md')
  denied(lead, 'Memory wiki/a.md')
  denied(lead, 'MEMORY.md')
  denied(lead, '..\\workspace\\project.js')
})
