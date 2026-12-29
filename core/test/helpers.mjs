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
