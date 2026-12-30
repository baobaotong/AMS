/* AMS 设置页（DSH Client 插件）。
 * 注册到 Settings 的 settings.section：共享系统配置的唯一写入窗口（DSH）+ 宿主配置。
 * 数据走同源 /ams/config 接口，每次打开/刷新都现读磁盘，不缓存旧值。 */
window.__ModuleLoader__.load({
  id: 'ams',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const CSS = [
      '.ams-root{max-width:760px;padding:2px 2px 24px;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6}',
      '.ams-lead{color:var(--dsw-alias-label-secondary);margin:0 0 12px}',
      '.ams-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:16px 18px;margin-top:16px;background:var(--dsw-alias-bg-layer-1)}',
      '.ams-card h2{font-size:15px;margin:0 0 4px}',
      '.ams-card .ams-hint{color:var(--dsw-alias-label-secondary);font-size:12.5px;margin:0 0 12px}',
      '.ams-row{display:grid;grid-template-columns:150px minmax(0,1fr);gap:10px 14px;align-items:center;margin:8px 0}',
      '.ams-row label{color:var(--dsw-alias-label-secondary);font-size:13px}',
      '.ams-input{width:100%;box-sizing:border-box;padding:6px 9px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px}',
      '.ams-input:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.ams-actions{display:flex;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap}',
      '.ams-btn{padding:6px 14px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px;cursor:pointer}',
      '.ams-btn.primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600}',
      '.ams-btn:disabled{opacity:.55;cursor:default}',
      '.ams-msg{margin:10px 0 0;font-size:13px}',
      '.ams-msg.ok{color:var(--dsw-alias-state-success-primary)}',
      '.ams-msg.err{color:var(--dsw-alias-state-error-primary)}',
      '.ams-meta{font-size:12.5px;color:var(--dsw-alias-label-secondary);margin:6px 0 0;word-break:break-all}',
      '.ams-meta code{font-size:12px}',
      '@media (max-width:560px){.ams-row{grid-template-columns:1fr;gap:2px}}',
    ].join('\n')

    async function apiGet() {
      let res
      try {
        res = await fetch('ams/config', { headers: { 'x-ams': '1' }, cache: 'no-store' })
      } catch (error) {
        throw new Error('连不上本地服务：' + (error && error.message ? error.message : String(error)))
      }
      const data = await res.json().catch(() => null)
      if (!data) throw new Error('服务返回了无法解析的内容（HTTP ' + res.status + '）')
      if (!data.ok) throw new Error(data.error || '读取配置失败')
      return data.data
    }

    async function apiPost(path, body) {
      let res
      try {
        res = await fetch('ams/' + path, {
          method: 'POST',
          headers: { 'x-ams': '1', 'content-type': 'application/json' },
          body: JSON.stringify(body || {}),
        })
      } catch (error) {
        throw new Error('连不上本地服务：' + (error && error.message ? error.message : String(error)))
      }
      const data = await res.json().catch(() => null)
      if (!data) throw new Error('服务返回了无法解析的内容（HTTP ' + res.status + '）')
      if (!data.ok) throw new Error(data.error || '保存失败')
      return data.data
    }

    function fmtTime(ms) {
      const d = new Date(ms)
      if (Number.isNaN(d.getTime())) return ''
      const p = (n) => String(n).padStart(2, '0')
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    }

    function Row(props) {
      return h('div', { className: 'ams-row' },
        h('label', { htmlFor: props.id }, props.label),
        h('input', {
          id: props.id, className: 'ams-input', type: props.type || 'text',
          value: props.value, placeholder: props.placeholder, disabled: props.disabled,
          onChange: (event) => props.onChange(event.target.value),
        })
      )
    }

    function AmsSettingsPage() {
      const [snapshot, setSnapshot] = useState(null)
      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [busy, setBusy] = useState('')
      const [sharedMsg, setSharedMsg] = useState(null)
      const [hostMsg, setHostMsg] = useState(null)
      const [shared, setShared] = useState({ nightly_time: '03:00', budget_cap_cny: '40', dreaming_host: 'dsh' })
      const [host, setHost] = useState({ memoria_path: '', analyzerRoute: '', organizerRoute: '', userLabel: '', assistantLabel: '' })

      const applySnapshot = useCallback((data) => {
        setSnapshot(data)
        setShared({
          nightly_time: String(data.shared.nightly_time ?? '03:00'),
          budget_cap_cny: String(data.shared.budget_cap_cny ?? '40'),
          dreaming_host: String(data.shared.dreaming_host ?? 'dsh'),
        })
        setHost({
          memoria_path: String(data.host.memoria_path ?? ''),
          analyzerRoute: String(data.host.analyzerRoute ?? ''),
          organizerRoute: String(data.host.organizerRoute ?? ''),
          userLabel: String(data.host.labels && data.host.labels.user ? data.host.labels.user : ''),
          assistantLabel: String(data.host.labels && data.host.labels.assistant ? data.host.labels.assistant : ''),
        })
      }, [])

      const load = useCallback(async () => {
        setLoading(true)
        setLoadError('')
        try {
          applySnapshot(await apiGet())
        } catch (error) {
          setLoadError(error && error.message ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }, [applySnapshot])

      useEffect(() => { void load() }, [load])

      async function saveShared() {
        setBusy('shared')
        setSharedMsg(null)
        try {
          const data = await apiPost('config/shared', {
            nightly_time: shared.nightly_time,
            budget_cap_cny: shared.budget_cap_cny,
            dreaming_host: shared.dreaming_host,
          })
          applySnapshot(data)
          setSharedMsg({ kind: 'ok', text: '已保存共享系统配置（立即生效，其他宿主也读这一份）。' })
        } catch (error) {
          setSharedMsg({ kind: 'err', text: error && error.message ? error.message : String(error) })
        } finally {
          setBusy('')
        }
      }

      async function saveHost() {
        setBusy('host')
        setHostMsg(null)
        try {
          const data = await apiPost('config/host', {
            memoria_path: host.memoria_path,
            analyzerRoute: host.analyzerRoute,
            organizerRoute: host.organizerRoute,
            labels: { user: host.userLabel, assistant: host.assistantLabel },
          })
          applySnapshot(data)
          setHostMsg({ kind: 'ok', text: '已保存宿主配置。模型配置下次整理即生效；记忆目录与说话人标签重载插件或重启 DSH 后生效。' })
        } catch (error) {
          setHostMsg({ kind: 'err', text: error && error.message ? error.message : String(error) })
        } finally {
          setBusy('')
        }
      }

      const header = h('div', null,
        h('h1', { style: { fontSize: '18px', margin: '0 0 6px' } }, 'AMS 记忆系统'),
        h('p', { className: 'ams-lead' }, '跨会话长期记忆：自动保存会话原文、注入 MEMORY.md 索引、在会话之间用 Dreaming 整理经验。这一页是共享系统配置的唯一写入窗口，同时管理 DSH 自己的宿主配置；每次打开或刷新都现读磁盘。')
      )

      if (loading && !snapshot) {
        return h('div', { className: 'ams-root' }, h('style', null, CSS), header, h('p', { className: 'ams-hint' }, '正在读取配置…'), loadError ? h('p', { className: 'ams-msg err' }, loadError) : null)
      }
      if (!snapshot) {
        return h('div', { className: 'ams-root' }, h('style', null, CSS), header,
          h('p', { className: 'ams-msg err' }, '读取配置失败：' + loadError),
          h('div', { className: 'ams-actions' }, h('button', { type: 'button', className: 'ams-btn', onClick: () => { void load() } }, '重试'))
        )
      }

      const sharedCard = h('section', { className: 'ams-card', 'aria-label': '共享系统配置' },
        h('h2', null, '共享系统配置'),
        h('p', { className: 'ams-hint' }, '这台电脑上所有使用 AMS 的 agent 共用；存在 ams/config.json，升级核心不覆盖。'),
        h(Row, { id: 'ams-nightly', label: '每晚整理时刻', value: shared.nightly_time, placeholder: '03:00（24 小时制 HH:MM）', disabled: busy === 'shared', onChange: (v) => setShared({ ...shared, nightly_time: v }) }),
        h(Row, { id: 'ams-budget', label: '每轮预算封顶（元）', type: 'number', value: shared.budget_cap_cny, placeholder: '40', disabled: busy === 'shared', onChange: (v) => setShared({ ...shared, budget_cap_cny: v }) }),
        h(Row, { id: 'ams-host', label: '主理宿主 dreaming_host', value: shared.dreaming_host, placeholder: 'dsh', disabled: busy === 'shared', onChange: (v) => setShared({ ...shared, dreaming_host: v }) }),
        h('p', { className: 'ams-meta' }, '只有主理宿主会按上面的时刻自动整理，并接手动整理入口。现在是 ' + (shared.dreaming_host === 'dsh' ? 'DSH 主理：每晚定时＋dreaming 工具生效。' : '「' + shared.dreaming_host + '」主理：DSH 的每晚定时不触发，dreaming 工具会提示去主理宿主发起。')),
        snapshot.shared.warnings && snapshot.shared.warnings.length > 0
          ? h('p', { className: 'ams-msg err' }, '当前配置文件有警告：' + snapshot.shared.warnings.join('；'))
          : null,
        h('div', { className: 'ams-actions' },
          h('button', { type: 'button', className: 'ams-btn primary', disabled: busy === 'shared', onClick: () => { void saveShared() } }, busy === 'shared' ? '保存中…' : '保存共享配置'),
          sharedMsg ? h('span', { className: 'ams-msg ' + sharedMsg.kind }, sharedMsg.text) : null
        ),
        h('p', { className: 'ams-meta' }, '文件：', h('code', null, snapshot.paths.sharedFile))
      )

      const hostCard = h('section', { className: 'ams-card', 'aria-label': 'DSH 宿主配置' },
        h('h2', null, 'DSH 宿主配置'),
        h('p', { className: 'ams-hint' }, '只属于 DSH 的参数：记忆目录、Dreaming 用哪个模型、原文里的说话人标签。不进共享配置、不进开源库、不随记忆备份。'),
        h(Row, { id: 'ams-memoria', label: '记忆目录 memoria_path', value: host.memoria_path, placeholder: 'C:\\Users\\你的名字\\.agents\\memoria', disabled: busy === 'host', onChange: (v) => setHost({ ...host, memoria_path: v }) }),
        h(Row, { id: 'ams-analyzer', label: '分析员模型', value: host.analyzerRoute, placeholder: 'provider/model（留空＝继承主理会话当前模型）', disabled: busy === 'host', onChange: (v) => setHost({ ...host, analyzerRoute: v }) }),
        h(Row, { id: 'ams-organizer', label: '整理员模型', value: host.organizerRoute, placeholder: 'provider/model（留空＝继承；可填更便宜的模型）', disabled: busy === 'host', onChange: (v) => setHost({ ...host, organizerRoute: v }) }),
        h(Row, { id: 'ams-user-label', label: '用户说话人标签', value: host.userLabel, placeholder: '用户', disabled: busy === 'host', onChange: (v) => setHost({ ...host, userLabel: v }) }),
        h(Row, { id: 'ams-assistant-label', label: '搭档说话人标签', value: host.assistantLabel, placeholder: '搭档', disabled: busy === 'host', onChange: (v) => setHost({ ...host, assistantLabel: v }) }),
        h('div', { className: 'ams-actions' },
          h('button', { type: 'button', className: 'ams-btn primary', disabled: busy === 'host', onClick: () => { void saveHost() } }, busy === 'host' ? '保存中…' : '保存宿主配置'),
          h('button', { type: 'button', className: 'ams-btn', disabled: !!busy, onClick: () => { void load() } }, '刷新（现读磁盘）'),
          hostMsg ? h('span', { className: 'ams-msg ' + hostMsg.kind }, hostMsg.text) : null
        ),
        h('p', { className: 'ams-meta' }, '文件：', h('code', null, snapshot.paths.hostFile)),
        h('p', { className: 'ams-meta' }, '当前记忆目录：', h('code', null, snapshot.paths.memoriaDir), '；模型单价（预算估算用）可在该文件的 models 里直接填写，或在 core/docs/agent-guide.md 查看格式。'),
        snapshot.host.error ? h('p', { className: 'ams-msg err' }, '宿主配置当前有错误：' + snapshot.host.error) : null
      )

      const reportLine = snapshot.latestReport
        ? h('p', { className: 'ams-meta' }, '最近一次 Dreaming 报告：', h('code', null, snapshot.latestReport.name), '（' + fmtTime(snapshot.latestReport.mtimeMs) + '）；完整报告在记忆目录的 Dreaming/reports/ 里。')
        : h('p', { className: 'ams-meta' }, '还没有 Dreaming 运行报告。用户说「整理一下记忆」或到每晚整理时刻后，这里会出现最近报告。')

      return h('div', { className: 'ams-root' }, h('style', null, CSS), header, loadError ? h('p', { className: 'ams-msg err' }, '刷新失败：' + loadError) : null, sharedCard, hostCard, reportLine)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'ams',
          order: 50,
          label: () => 'AMS 记忆系统',
        }, AmsSettingsPage))
      },
    }
  },
})
