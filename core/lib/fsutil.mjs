// AMS 共享核心：文件写入与清理工具（宿主无关）。
// 所有覆盖式写入都走「同目录临时文件 → 改名原子替换 → 读回确认」，失败时旧文件原样保留。
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

export function tempPathFor(file) {
  return join(dirname(file), `.${basename(file)}.ams-tmp-${process.pid}-${randomBytes(5).toString('hex')}`)
}

export function atomicWriteFile(file, content, encoding = 'utf8') {
  ensureDir(dirname(file))
  const tmp = tempPathFor(file)
  try {
    writeFileSync(tmp, content, { encoding, flag: 'wx' })
    renameSync(tmp, file)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // 临时文件清不掉也不能盖掉原错误；下次运行清理遗留临时文件。
    }
    throw error
  }
  let back
  try {
    back = readFileSync(file, encoding)
  } catch (error) {
    throw new Error(`AMS 原子写入后读回失败：${file}（${error?.message ?? error}）`)
  }
  if (back !== content) throw new Error(`AMS 原子写入读回内容不一致：${file}`)
  return { path: file }
}

export function appendText(file, text, encoding = 'utf8') {
  ensureDir(dirname(file))
  appendFileSync(file, text, { encoding })
}

// 写完读回校验，最多 3 轮（知识 wiki 建库角色写入用；原设计 L75）。
// 每轮都是完整的原子写 + 读回逐字比对；3 轮都不过则返回失败，不伪造成功。
export function verifiedWriteFile(file, content, options = {}) {
  const limit = Math.max(1, Math.min(3, Number(options.maxAttempts ?? 3) || 3))
  const writeImpl = typeof options.writeImpl === 'function' ? options.writeImpl : atomicWriteFile
  const errors = []
  for (let attempt = 1; attempt <= limit; attempt++) {
    try {
      writeImpl(file, content)
      let back
      try {
        back = readFileSync(file, 'utf8')
      } catch (error) {
        throw new Error(`读回失败：${error?.message ?? error}`)
      }
      if (back === content) return { ok: true, attempts: attempt, path: file }
      throw new Error('读回内容与写入内容不一致')
    } catch (error) {
      errors.push(`第 ${attempt} 轮：${error?.message ?? error}`)
    }
  }
  return { ok: false, attempts: limit, path: file, error: errors.join('；') }
}

export function readTextIfExists(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

// 清掉崩溃遗留的 .ams-tmp-* 临时文件；它们不是记忆文件，不进检索。
export function cleanupStaleTemps(rootDir) {
  const removed = []
  if (!rootDir || !existsSync(rootDir)) return removed
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === '.git') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (entry.isFile() && /\.ams-tmp-/.test(entry.name)) {
        try {
          unlinkSync(full)
          removed.push(full)
        } catch {
          // 删不掉的留给下次。
        }
      }
    }
  }
  walk(rootDir)
  return removed
}

// 乐观合并写入（对应原设计 L127–128）：改前读最新内容，写出后读回；被别的写者覆盖就基于最新内容
// 再合入自己的事实并写回，直到自己的内容落地。merge(before) 必须幂等：内容已在时返回 before。
export function optimisticEdit(file, merge, options = {}) {
  const maxAttempts = options.maxAttempts ?? 8
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const before = readTextIfExists(file) ?? ''
    const next = merge(before)
    if (next === before) return { ok: true, attempts: attempt, changed: false }
    atomicWriteFile(file, next)
    if (typeof options.onBeforeReadback === 'function') options.onBeforeReadback(attempt)
    let back = ''
    try {
      back = readFileSync(file, 'utf8')
    } catch {
      // 读不到按被覆盖处理，下一轮重读合并。
    }
    if (back === next) return { ok: true, attempts: attempt, changed: true }
  }
  throw new Error(`AMS 乐观合并写入 ${maxAttempts} 次仍未稳定（自己的内容一直没落地）：${file}`)
}
