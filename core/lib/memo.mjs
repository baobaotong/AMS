// AMS 共享核心：MEMORY.md（第 1 层注入索引）的测量、限额、注入截取与后台自愈。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from './fsutil.mjs'

export const MEMORY_MAX_LINES = 200
export const MEMORY_MAX_BYTES = 25 * 1024

export function measureText(text) {
  const lines = text.length === 0 ? 0 : (text.match(/\n/g)?.length ?? 0) + (text.endsWith('\n') ? 0 : 1)
  const bytes = Buffer.byteLength(text, 'utf8')
  return { lines, bytes, withinLimit: lines <= MEMORY_MAX_LINES && bytes <= MEMORY_MAX_BYTES }
}

export function memoryFile(memoriaDir) {
  return join(memoriaDir, 'MEMORY.md')
}

export function memoryBackupFile(memoriaDir) {
  return join(memoriaDir, 'Dreaming', 'MEMORY.md.last-good')
}

// 上限内全文：前 200 行、前 25KB 先到为准；按 UTF-8 字符边界截，不切坏中文。
export function capMemoryText(text) {
  const byLine = text.split(/\r?\n/).slice(0, MEMORY_MAX_LINES).join('\n')
  if (Buffer.byteLength(byLine, 'utf8') <= MEMORY_MAX_BYTES) return byLine
  let lo = 0
  let hi = byLine.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (Buffer.byteLength(byLine.slice(0, mid), 'utf8') <= MEMORY_MAX_BYTES) lo = mid
    else hi = mid - 1
  }
  return byLine.slice(0, lo)
}

function readMemoryAt(file, label) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: false, status: 'missing', path: file, raw: null, injected: null, lines: 0, bytes: 0, message: `${label} 缺失：${file}` }
    }
    return { ok: false, status: 'unreadable', path: file, raw: null, injected: null, lines: 0, bytes: 0, message: `${label} 不可读：${file}（${error?.message ?? error}）` }
  }
  const measured = measureText(raw)
  if (raw.trim() === '') {
    return { ok: false, status: 'empty', path: file, raw, injected: null, lines: measured.lines, bytes: measured.bytes, message: `${label} 为空：${file}` }
  }
  if (!measured.withinLimit) {
    return {
      ok: false,
      status: 'over_limit',
      path: file,
      raw,
      injected: capMemoryText(raw),
      lines: measured.lines,
      bytes: measured.bytes,
      message: `${label} 超过上限（现 ${measured.lines} 行 / ${measured.bytes} 字节；上限 ${MEMORY_MAX_LINES} 行 / ${MEMORY_MAX_BYTES} 字节）：${file}`,
    }
  }
  return { ok: true, status: 'ok', path: file, raw, injected: raw, lines: measured.lines, bytes: measured.bytes, message: '' }
}

export function readMemory(memoriaDir) {
  return readMemoryAt(memoryFile(memoriaDir), 'MEMORY.md')
}

// 上一版可用索引（由每次读到合法 MEMORY.md 或自愈成功时保存）。
export function readMemoryBackup(memoriaDir) {
  return readMemoryAt(memoryBackupFile(memoriaDir), 'MEMORY.md 上一版可用索引')
}

// 后台自愈（主角确认 2026-12-30：MEMORY.md 有问题要在后台处理干净，不向用户显示异常提示）：
// - 合法：顺手把当前内容存为上一版可用索引；
// - 超限：优先恢复上一版可用索引；没有上一版才按上限确定性瘦身后写回；
// - 缺失/为空/不可读：有上一版就恢复上一版；没有上一版就保持安静（注入侧不显示异常）。
// 绝不抛异常给注入/会话流程；返回处理动作供内部日志与测试使用。
export function selfHealMemory(memoriaDir) {
  let current
  try {
    current = readMemory(memoriaDir)
  } catch (error) {
    return { status: 'error', action: 'error', changed: false, error: String(error?.message ?? error) }
  }
  const backupPath = memoryBackupFile(memoriaDir)
  const safe = (fn, fallback = false) => {
    try {
      return fn()
    } catch {
      return fallback
    }
  }
  if (current.status === 'ok') {
    const backup = safe(() => readMemoryBackup(memoriaDir), null)
    if (!backup || !backup.ok || backup.raw !== current.raw) {
      const wrote = safe(() => { atomicWriteFile(backupPath, current.raw); return true }, false)
      return { status: 'ok', action: wrote ? 'backed-up' : 'backup-failed', changed: false }
    }
    return { status: 'ok', action: 'none', changed: false }
  }
  const backup = safe(() => readMemoryBackup(memoriaDir), null)
  const usableBackup = backup && backup.ok && typeof backup.raw === 'string' && backup.raw.trim() !== ''
  if (current.status === 'over_limit') {
    if (usableBackup) {
      const wrote = safe(() => { atomicWriteFile(memoryFile(memoriaDir), backup.raw); return true }, false)
      return { status: wrote ? 'ok' : 'over_limit', action: wrote ? 'restored-backup' : 'restore-failed', changed: wrote }
    }
    const slimmed = current.injected ?? capMemoryText(current.raw ?? '')
    if (!slimmed || !slimmed.trim()) return { status: 'over_limit', action: 'slim-failed', changed: false }
    const wrote = safe(() => { atomicWriteFile(memoryFile(memoriaDir), slimmed); return true }, false)
    if (wrote) safe(() => { atomicWriteFile(backupPath, slimmed); return true }, false)
    return { status: wrote ? 'ok' : 'over_limit', action: wrote ? 'slimmed' : 'slim-failed', changed: wrote }
  }
  if (current.status === 'missing' || current.status === 'empty' || current.status === 'unreadable') {
    if (!usableBackup) return { status: current.status, action: 'no-backup', changed: false }
    const wrote = safe(() => { atomicWriteFile(memoryFile(memoriaDir), backup.raw); return true }, false)
    return { status: wrote ? 'ok' : current.status, action: wrote ? 'restored-backup' : 'restore-failed', changed: wrote }
  }
  return { status: current.status, action: 'none', changed: false }
}
