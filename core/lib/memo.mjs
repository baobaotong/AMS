// AMS 共享核心：MEMORY.md（第 1 层注入索引）的测量、限额与注入截取。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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

export function readMemory(memoriaDir) {
  const file = memoryFile(memoriaDir)
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: false, status: 'missing', path: file, raw: null, injected: null, lines: 0, bytes: 0, message: `MEMORY.md 缺失：${file}` }
    }
    return { ok: false, status: 'unreadable', path: file, raw: null, injected: null, lines: 0, bytes: 0, message: `MEMORY.md 不可读：${file}（${error?.message ?? error}）` }
  }
  const measured = measureText(raw)
  if (raw.trim() === '') {
    return { ok: false, status: 'empty', path: file, raw, injected: null, lines: measured.lines, bytes: measured.bytes, message: `MEMORY.md 为空：${file}` }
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
      message: `MEMORY.md 超过上限（现 ${measured.lines} 行 / ${measured.bytes} 字节；上限 ${MEMORY_MAX_LINES} 行 / ${MEMORY_MAX_BYTES} 字节）：${file}`,
    }
  }
  return { ok: true, status: 'ok', path: file, raw, injected: raw, lines: measured.lines, bytes: measured.bytes, message: '' }
}
