import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCore } from '../index.js'
import { readSettingsSnapshot, saveHostConfig, saveSharedConfig, validateHostInput, validateSharedInput } from '../lib/settings.mjs'
import { makeTemp } from '../../../core/test/helpers.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const core = loadCore(join(here, '..', '..', '..', 'core'))

test('设置快照与保存：共享配置唯一写窗口、宿主配置合并保留未知字段与手写 models；不显示/不暴露模型配置项；非法输入被拒且不写坏文件', () => {
  const t = makeTemp('ams-settings-')
  try {
    const amsDir = join(t.dir, 'ams')
    const hostConfigFile = join(t.dir, 'dsh', 'ams', 'config.json')
    const memoriaDir = join(t.dir, 'memoria')
    mkdirSync(amsDir, { recursive: true })
    mkdirSync(memoriaDir, { recursive: true })
    const home = join(t.dir, 'home')

    // 缺失时给默认值
    const snap0 = readSettingsSnapshot({ core, amsDir, hostConfigFile, memoriaDir, home })
    assert.equal(snap0.shared.nightly_time, '03:00')
    assert.equal(snap0.shared.budget_cap_cny, 40)
    assert.equal(snap0.shared.dreaming_host, 'dsh')
    assert.equal(snap0.host.memoria_path, join(home, '.agents', 'memoria'))
    assert.equal('analyzerRoute' in snap0.host, false)
    assert.equal('organizerRoute' in snap0.host, false)
    assert.equal('models' in snap0.host, false)
    assert.equal(snap0.latestReport, null)
    // 设置页源码不显示任何模型配置项（主人 2026-12-30：不主动配置、别显示出来）
    const clientSource = readFileSync(join(here, '..', 'client.js'), 'utf8')
    for (const needle of ['分析员模型', '整理员模型', 'ams-analyzer', 'ams-organizer', 'analyzerRoute', 'organizerRoute', '模型单价']) {
      assert.equal(clientSource.includes(needle), false, `设置页不应再显示模型配置项：${needle}`)
    }

    // 共享配置：非法不写
    assert.equal(validateSharedInput(core, { nightly_time: '3:99', budget_cap_cny: 40, dreaming_host: 'dsh' }).ok, false)
    assert.equal(validateSharedInput(core, { nightly_time: '03:00', budget_cap_cny: 0, dreaming_host: 'dsh' }).ok, false)
    assert.equal(validateSharedInput(core, { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: ' ' }).ok, false)
    assert.equal(saveSharedConfig({ core, amsDir, body: { nightly_time: 'nope', budget_cap_cny: 40, dreaming_host: 'dsh' } }).ok, false)
    assert.deepEqual(readdirSync(amsDir), [])
    const savedShared = saveSharedConfig({ core, amsDir, body: { nightly_time: '04:15', budget_cap_cny: '12.5', dreaming_host: 'dsh' } })
    assert.equal(savedShared.ok, true)
    assert.deepEqual(JSON.parse(readFileSync(join(amsDir, 'config.json'), 'utf8')), { nightly_time: '04:15', budget_cap_cny: 12.5, dreaming_host: 'dsh' })

    // 宿主配置：首次保存；旧表单里的 analyzerRoute/organizerRoute 字段不再生效、被忽略
    const savedHost = saveHostConfig({
      core, hostConfigFile, home,
      body: { memoria_path: memoriaDir, analyzerRoute: 'ignored/model', organizerRoute: 'ignored/model', labels: { user: '用户', assistant: '搭档' } },
    })
    assert.equal(savedHost.ok, true)
    let hostRaw = JSON.parse(readFileSync(hostConfigFile, 'utf8'))
    assert.equal(hostRaw.memoria_path, memoriaDir)
    assert.equal('models' in hostRaw, false)
    assert.deepEqual(hostRaw.labels, { user: '用户', assistant: '搭档' })

    // 手改配置文件写入 models 与未知字段后，再从设置页保存：原样保留，不覆盖/不暴露
    hostRaw.models = { analyzer: { provider: 'p', model: 'a', pricing: { input_cny_per_million: 1, output_cny_per_million: 2 } } }
    hostRaw.extra = 'keep-me'
    writeFileSync(hostConfigFile, JSON.stringify(hostRaw), 'utf8')
    const updated = saveHostConfig({
      core, hostConfigFile, home,
      body: { memoria_path: memoriaDir, labels: { user: '用户', assistant: '搭档' } },
    })
    assert.equal(updated.ok, true)
    hostRaw = JSON.parse(readFileSync(hostConfigFile, 'utf8'))
    assert.equal(hostRaw.extra, 'keep-me')
    assert.deepEqual(hostRaw.models, { analyzer: { provider: 'p', model: 'a', pricing: { input_cny_per_million: 1, output_cny_per_million: 2 } } })

    // 再读快照：现读磁盘，最近报告正确，且不含模型配置项
    mkdirSync(join(memoriaDir, 'Dreaming', 'reports'), { recursive: true })
    writeFileSync(join(memoriaDir, 'Dreaming', 'reports', '2026-12-30_0300-nightly.md'), '# report\n', 'utf8')
    const snap = readSettingsSnapshot({ core, amsDir, hostConfigFile, memoriaDir, home })
    assert.equal(snap.shared.nightly_time, '04:15')
    assert.equal(snap.shared.budget_cap_cny, 12.5)
    assert.equal('analyzerRoute' in snap.host, false)
    assert.equal('organizerRoute' in snap.host, false)
    assert.equal('models' in snap.host, false)
    assert.equal(snap.host.labels.user, '用户')
    assert.equal(snap.latestReport.name, '2026-12-30_0300-nightly.md')
    // 合法输入只改记忆目录/标签；手写 models 始终原样保留
    const kept = validateHostInput(core, { memoria_path: memoriaDir, labels: {} }, hostRaw, home)
    assert.equal(kept.ok, true)
    assert.deepEqual(kept.value.models, hostRaw.models)
    // 没有遗留临时文件
    for (const d of [amsDir, join(t.dir, 'dsh', 'ams')]) {
      assert.equal(readdirSync(d).some((f) => f.includes('.ams-tmp-')), false)
    }
  } finally {
    t.cleanup()
  }
})
