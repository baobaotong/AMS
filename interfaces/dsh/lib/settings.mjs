// DSH 适配器：AMS 设置页的读写逻辑（共享系统配置唯一写入窗口 + 宿主配置）。
// 每次读取都现读磁盘，不留旧缓存。
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ROLES = ['analyzer', 'organizer']
const ROLE_LABEL = { analyzer: '分析员', organizer: '整理员' }

export function readSettingsSnapshot({ core, amsDir, hostConfigFile, memoriaDir, home = homedir() }) {
  const sys = core.loadSystemConfig(amsDir)
  let hostConfig = null
  let hostError = null
  try {
    hostConfig = core.loadHostConfig(hostConfigFile, home)
  } catch (error) {
    hostError = error?.message ?? String(error)
  }
  const models = hostConfig?.models ?? {}
  const routes = {}
  for (const role of ROLES) {
    const spec = models[role]
    routes[role] = spec && typeof spec.provider === 'string' && typeof spec.model === 'string' && spec.provider && spec.model
      ? `${spec.provider}/${spec.model}`
      : ''
  }
  let latestReport = null
  try {
    const dir = join(memoriaDir, 'Dreaming', 'reports')
    if (existsSync(dir)) {
      const files = readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => ({ name: f, mtimeMs: statSync(join(dir, f)).mtimeMs }))
      files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
      if (files[0]) latestReport = { name: files[0].name, mtimeMs: files[0].mtimeMs }
    }
  } catch {
    // 最近报告只是展示信息，读不到不挡设置页
  }
  return {
    shared: {
      nightly_time: sys.config.nightly_time,
      budget_cap_cny: sys.config.budget_cap_cny,
      dreaming_host: sys.config.dreaming_host,
      file: sys.file,
      exists: sys.fileExists,
      warnings: sys.warnings,
    },
    host: {
      memoria_path: hostConfig?.memoria_path ?? core.defaultMemoriaPath(home),
      labels: hostConfig?.labels ?? { ...core.DEFAULT_HOST_CONFIG.labels },
      analyzerRoute: routes.analyzer,
      organizerRoute: routes.organizer,
      models,
      file: hostConfigFile,
      exists: existsSync(hostConfigFile),
      error: hostError,
    },
    paths: { sharedFile: sys.file, hostFile: hostConfigFile, memoriaDir },
    latestReport,
  }
}

export function validateSharedInput(core, body) {
  const nightly = String(body?.nightly_time ?? '').trim()
  if (!core.isValidTime(nightly)) return { ok: false, error: '每晚整理时刻必须是 HH:MM（例如 03:00）' }
  const budget = Number(body?.budget_cap_cny)
  if (!Number.isFinite(budget) || budget <= 0) return { ok: false, error: '每轮预算封顶必须是正数（元）' }
  const host = String(body?.dreaming_host ?? '').trim()
  if (!host) return { ok: false, error: '主理宿主 dreaming_host 不能为空' }
  return { ok: true, value: { nightly_time: nightly, budget_cap_cny: budget, dreaming_host: host } }
}

export function validateHostInput(core, body, currentRaw, home = homedir()) {
  const memoriaRaw = String(body?.memoria_path ?? '').trim()
  if (!memoriaRaw) return { ok: false, error: '记忆目录 memoria_path 不能为空' }
  const memoria_path = core.expandPath(memoriaRaw, home)
  if (!memoria_path) return { ok: false, error: '记忆目录 memoria_path 不合法' }
  const base = currentRaw && typeof currentRaw === 'object' && !Array.isArray(currentRaw) ? structuredClone(currentRaw) : {}
  const models = base.models && typeof base.models === 'object' && !Array.isArray(base.models) ? base.models : {}
  for (const role of ROLES) {
    const route = String(body?.[`${role}Route`] ?? '').trim()
    if (!route) {
      delete models[role]
      continue
    }
    const slash = route.indexOf('/')
    if (slash <= 0 || slash === route.length - 1) {
      return { ok: false, error: `${ROLE_LABEL[role]}模型格式应是 provider/model（例如 deepseek-account/deepseek-flash）；留空表示继承主理会话当前模型` }
    }
    const provider = route.slice(0, slash).trim()
    const model = route.slice(slash + 1).trim()
    if (!provider || !model) return { ok: false, error: `${ROLE_LABEL[role]}模型的 provider 和 model 都不能为空` }
    models[role] = { ...(models[role] && typeof models[role] === 'object' ? models[role] : {}), provider, model }
  }
  const labels = base.labels && typeof base.labels === 'object' && !Array.isArray(base.labels) ? base.labels : {}
  for (const key of ['user', 'assistant']) {
    const value = String(body?.labels?.[key] ?? '').trim()
    if (value) labels[key] = value
  }
  return { ok: true, value: { ...base, memoria_path, models, labels } }
}

export function saveSharedConfig({ core, amsDir, body }) {
  const checked = validateSharedInput(core, body)
  if (!checked.ok) return checked
  try {
    core.atomicWriteFile(join(amsDir, 'config.json'), `${JSON.stringify(checked.value, null, 2)}\n`)
    return { ok: true, value: checked.value }
  } catch (error) {
    return { ok: false, error: `写共享系统配置失败：${error?.message ?? error}` }
  }
}

export function saveHostConfig({ core, hostConfigFile, body, home = homedir() }) {
  let currentRaw = null
  try {
    currentRaw = core.readJsonOrNull(hostConfigFile, '宿主配置')
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) }
  }
  const checked = validateHostInput(core, body, currentRaw, home)
  if (!checked.ok) return checked
  try {
    core.atomicWriteFile(hostConfigFile, `${JSON.stringify(checked.value, null, 2)}\n`)
    return { ok: true, value: checked.value }
  } catch (error) {
    return { ok: false, error: `写宿主配置失败：${error?.message ?? error}` }
  }
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readJsonBody(req, limit = 256 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('请求内容过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是 JSON 对象')
  return parsed
}

export function registerAmsRoutes(webServer, { core, amsDir, hostConfigFile, memoriaDir, logError = () => {} }) {
  const routes = []
  const add = (method, sub, handler) => {
    const dispose = webServer.register({
      kind: 'exact',
      path: `/ams${sub}`,
      handler: async (req, res) => {
        try {
          if (req.headers['x-ams'] !== '1') {
            sendJson(res, 403, { ok: false, error: '缺少同源请求标记' })
            return
          }
          if ((req.method || 'GET').toUpperCase() !== method) {
            res.setHeader('allow', method)
            sendJson(res, 405, { ok: false, error: '不支持的请求方法' })
            return
          }
          let body = {}
          if (method === 'POST') {
            try {
              body = await readJsonBody(req)
            } catch (error) {
              sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
              return
            }
          }
          await handler(body, res)
        } catch (error) {
          logError(`AMS 设置接口出错：${error?.message ?? error}`)
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
          else {
            try {
              res.end()
            } catch {
              // ignore
            }
          }
        }
      },
    })
    routes.push(dispose)
  }
  add('GET', '/config', async (_body, res) => {
    try {
      sendJson(res, 200, { ok: true, data: readSettingsSnapshot({ core, amsDir, hostConfigFile, memoriaDir }) })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  })
  add('POST', '/config/shared', async (body, res) => {
    const result = saveSharedConfig({ core, amsDir, body })
    if (!result.ok) {
      sendJson(res, 400, { ok: false, error: result.error })
      return
    }
    sendJson(res, 200, { ok: true, data: readSettingsSnapshot({ core, amsDir, hostConfigFile, memoriaDir }) })
  })
  add('POST', '/config/host', async (body, res) => {
    const result = saveHostConfig({ core, hostConfigFile, body })
    if (!result.ok) {
      sendJson(res, 400, { ok: false, error: result.error })
      return
    }
    sendJson(res, 200, { ok: true, data: readSettingsSnapshot({ core, amsDir, hostConfigFile, memoriaDir }) })
  })
  return () => {
    for (const dispose of routes) {
      try {
        dispose()
      } catch {
        // ignore
      }
    }
  }
}
