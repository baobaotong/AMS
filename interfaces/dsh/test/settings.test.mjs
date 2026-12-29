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

test('设置快照与保存：共享配置唯一写窗口、宿主配置合并保留未知字段与单价；非法输入被拒且不写坏文件', () => {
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
    assert.equal(snap0.latestReport, null)

    // 共享配置：非法不写
    assert.equal(validateSharedInput(core, { nightly_time: '3:99', budget_cap_cny: 40, dreaming_host: 'dsh' }).ok, false)
    assert.equal(validateSharedInput(core, { nightly_time: '03:00', budget_cap_cny: 0, dreaming_host: 'dsh' }).ok, false)
    assert.equal(validateSharedInput(core, { nightly_time: '03:00', budget_cap_cny: 40, dreaming_host: ' ' }).ok, false)
    assert.equal(saveSharedConfig({ core, amsDir, body: { nightly_time: 'nope', budget_cap_cny: 40, dreaming_host: 'dsh' } }).ok, false)
    assert.deepEqual(readdirSync(amsDir), [])
    const savedShared = saveSharedConfig({ core, amsDir, body: { nightly_time: '04:15', budget_cap_cny: '12.5', dreaming_host: 'dsh' } })
    assert.equal(savedShared.ok, true)
    assert.deepEqual(JSON.parse(readFileSync(join(amsDir, 'config.json'), 'utf8')), { nightly_time: '04:15', budget_cap_cny: 12.5, dreaming_host: 'dsh' })

    // 宿主配置：首次保存
    const bad = saveHostConfig({ core, hostConfigFile, home, body: { memoria_path: memoriaDir, analyzerRoute: 'bad-route', organizerRoute: '', labels: { user: '用户', assistant: '搭档' } } })
    assert.equal(bad.ok, false)
    assert.match(bad.error, /provider\/model/)
    const savedHost = saveHostConfig({
      core, hostConfigFile, home,
      body: { memoria_path: memoriaDir, analyzerRoute: 'p/a', organizerRoute: '', labels: { user: '用户', assistant: '搭档' } },
    })
    assert.equal(savedHost.ok, true)
    let hostRaw = JSON.parse(readFileSync(hostConfigFile, 'utf8'))
    assert.equal(hostRaw.memoria_path, memoriaDir)
    assert.deepEqual(hostRaw.models, { analyzer: { provider: 'p', model: 'a' } })
    assert.deepEqual(hostRaw.labels, { user: '用户', assistant: '搭档' })

    // 保留未知字段与已有单价；改路由只换 provider/model
    hostRaw.models.analyzer.pricing = { input_cny_per_million: 1, output_cny_per_million: 2 }
    hostRaw.extra = 'keep-me'
    writeFileSync(hostConfigFile, JSON.stringify(hostRaw), 'utf8')
    const updated = saveHostConfig({
      core, hostConfigFile, home,
      body: { memoria_path: memoriaDir, analyzerRoute: 'p2/a2', organizerRoute: 'p/cheap', labels: { user: '用户', assistant: '搭档' } },
    })
    assert.equal(updated.ok, true)
    hostRaw = JSON.parse(readFileSync(hostConfigFile, 'utf8'))
    assert.equal(hostRaw.extra, 'keep-me')
    assert.deepEqual(hostRaw.models.analyzer, { provider: 'p2', model: 'a2', pricing: { input_cny_per_million: 1, output_cny_per_million: 2 } })
    assert.deepEqual(hostRaw.models.organizer, { provider: 'p', model: 'cheap' })

    // 再读快照：现读磁盘，路由与最近报告正确
    mkdirSync(join(memoriaDir, 'Dreaming', 'reports'), { recursive: true })
    writeFileSync(join(memoriaDir, 'Dreaming', 'reports', '2026-12-30_0300-nightly.md'), '# report\n', 'utf8')
    const snap = readSettingsSnapshot({ core, amsDir, hostConfigFile, memoriaDir, home })
    assert.equal(snap.shared.nightly_time, '04:15')
    assert.equal(snap.shared.budget_cap_cny, 12.5)
    assert.equal(snap.host.analyzerRoute, 'p2/a2')
    assert.equal(snap.host.organizerRoute, 'p/cheap')
    assert.equal(snap.host.labels.user, '用户')
    assert.equal(snap.latestReport.name, '2026-12-30_0300-nightly.md')
    // 清空路由 → 删除该角色（继承主理会话当前模型）
    const cleared = validateHostInput(core, { memoria_path: memoriaDir, analyzerRoute: '', organizerRoute: '', labels: {} }, hostRaw, home)
    assert.equal(cleared.ok, true)
    assert.deepEqual(cleared.value.models, {})
    // 没有遗留临时文件
    for (const d of [amsDir, join(t.dir, 'dsh', 'ams')]) {
      assert.equal(readdirSync(d).some((f) => f.includes('.ams-tmp-')), false)
    }
  } finally {
    t.cleanup()
  }
})
