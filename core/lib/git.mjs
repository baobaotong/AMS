// AMS 共享核心：本地 git 备份（每次 Dreaming 运行前提交跑前干净状态；不 gc/prune，历史自然 ≥30 天）。
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

function pad(n) {
  return String(n).padStart(2, '0')
}

function stamp(now) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
}

function git(args, cwd) {
  try {
    return execFileSync('git', [
      '-c', 'user.name=AMS',
      '-c', 'user.email=ams@localhost',
      '-c', 'core.autocrlf=false',
      '-c', 'core.quotepath=false',
      '-c', 'commit.gpgsign=false',
      ...args,
    ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, windowsHide: true })
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : ''
    throw new Error(`git ${args[0]} 失败：${stderr || error?.message || error}`)
  }
}

export function gitBackup(memoriaDir, { now = new Date() } = {}) {
  if (!existsSync(join(memoriaDir, '.git'))) {
    git(['init', '-b', 'main'], memoriaDir)
  }
  const status = git(['status', '--porcelain'], memoriaDir)
  let committed = false
  if (status.trim() !== '') {
    git(['add', '-A'], memoriaDir)
    git(['commit', '--no-verify', '-m', `AMS: 整理前备份 ${stamp(now)}`], memoriaDir)
    committed = true
  }
  const head = git(['rev-parse', '--short', 'HEAD'], memoriaDir).trim()
  return { ok: true, committed, head }
}

export function gitLogCount(memoriaDir) {
  if (!existsSync(join(memoriaDir, '.git'))) return 0
  try {
    return Number(git(['rev-list', '--count', 'HEAD'], memoriaDir).trim()) || 0
  } catch {
    return 0
  }
}
