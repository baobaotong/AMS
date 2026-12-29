// AMS 共享核心：共享系统配置与宿主配置的读取和默认值（宿主无关）。
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'

export const DEFAULT_SYSTEM_CONFIG = Object.freeze({
  nightly_time: '03:00',
  budget_cap_cny: 40,
  dreaming_host: 'dsh',
})

export function isValidTime(value) {
  return typeof value === 'string' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(value.trim())
}

export function parseTimeToMinutes(value) {
  if (!isValidTime(value)) return null
  const [h, m] = value.trim().split(':').map(Number)
  return h * 60 + m
}

export function readJsonOrNull(file, label = 'JSON 文件') {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new Error(`${label}不可读：${file}（${error?.message ?? error}）`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${label}不是合法 JSON：${file}（${error.message}）`)
  }
}

// 共享系统配置：ams/config.json。缺失用默认值；非法字段回退默认并记 warning。
export function loadSystemConfig(amsDir) {
  const file = join(amsDir, 'config.json')
  const config = { ...DEFAULT_SYSTEM_CONFIG }
  const warnings = []
  const parsed = readJsonOrNull(file, '共享系统配置')
  if (!parsed) return { config, warnings, file, fileExists: false }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { config, warnings: [`共享系统配置必须是 JSON 对象，已全部使用默认值：${file}`], file, fileExists: true }
  }
  if (parsed.nightly_time !== undefined) {
    if (isValidTime(parsed.nightly_time)) config.nightly_time = parsed.nightly_time.trim()
    else warnings.push(`nightly_time 非法（${JSON.stringify(parsed.nightly_time)}），使用默认 ${DEFAULT_SYSTEM_CONFIG.nightly_time}`)
  }
  if (parsed.budget_cap_cny !== undefined) {
    if (typeof parsed.budget_cap_cny === 'number' && Number.isFinite(parsed.budget_cap_cny) && parsed.budget_cap_cny > 0) config.budget_cap_cny = parsed.budget_cap_cny
    else warnings.push(`budget_cap_cny 非法（${JSON.stringify(parsed.budget_cap_cny)}），使用默认 ${DEFAULT_SYSTEM_CONFIG.budget_cap_cny}`)
  }
  if (parsed.dreaming_host !== undefined) {
    if (typeof parsed.dreaming_host === 'string' && parsed.dreaming_host.trim()) config.dreaming_host = parsed.dreaming_host.trim()
    else warnings.push(`dreaming_host 非法，使用默认 ${DEFAULT_SYSTEM_CONFIG.dreaming_host}`)
  }
  return { config, warnings, file, fileExists: true }
}

export function expandPath(value, home = homedir()) {
  if (typeof value !== 'string') return null
  let text = value.trim()
  if (!text) return null
  text = text.replaceAll('%USERPROFILE%', home).replace(/^~(?=$|[\\/])/, home)
  return resolve(text)
}

export function defaultMemoriaPath(home = homedir()) {
  return join(home, '.agents', 'memoria')
}

export const DEFAULT_HOST_CONFIG = Object.freeze({
  models: {},
  labels: { user: '用户', assistant: '助手' },
})

// 宿主配置（DSH：~/.dsh/ams/config.json）。缺失用默认值；字段结构非法则抛错，由调用方决定大声报还是降级。
export function loadHostConfig(file, home = homedir()) {
  const parsed = readJsonOrNull(file, '宿主配置')
  const config = {
    memoria_path: defaultMemoriaPath(home),
    models: {},
    labels: { ...DEFAULT_HOST_CONFIG.labels },
    file,
    fileExists: parsed !== null,
  }
  if (!parsed) return config
  if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`宿主配置必须是 JSON 对象：${file}`)
  if (parsed.memoria_path !== undefined) {
    const expanded = expandPath(parsed.memoria_path, home)
    if (!expanded) throw new Error(`宿主配置 memoria_path 非法：${file}`)
    config.memoria_path = expanded
  }
  if (parsed.models !== undefined) {
    if (typeof parsed.models !== 'object' || parsed.models === null || Array.isArray(parsed.models)) throw new Error(`宿主配置 models 必须是对象：${file}`)
    config.models = parsed.models
  }
  if (parsed.labels !== undefined) {
    if (typeof parsed.labels !== 'object' || parsed.labels === null || Array.isArray(parsed.labels)) throw new Error(`宿主配置 labels 必须是对象：${file}`)
    for (const key of ['user', 'assistant']) {
      if (typeof parsed.labels[key] === 'string' && parsed.labels[key].trim()) config.labels[key] = parsed.labels[key].trim()
    }
  }
  return config
}

export function defaultDshHome(home = homedir(), env = process.env) {
  return env.DSH_HOME && env.DSH_HOME.trim() ? resolve(env.DSH_HOME.trim()) : join(home, '.dsh')
}

export function defaultAmsDir(home = homedir(), env = process.env) {
  return env.AMS_HOME && env.AMS_HOME.trim() ? resolve(env.AMS_HOME.trim()) : join(home, '.agents', 'software', 'ams')
}

export function fileExists(path) {
  return existsSync(path)
}
