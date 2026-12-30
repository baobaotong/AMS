# AMS · DeepSeek Harness 适配器（DSH 插件包）

这是 AMS 的 DSH 薄适配器：`package.json` 名字是 `ams`，装进 DSH profile 后会在插件列表显示「AMS 记忆系统」。它只做 DSH 平台相关的事（原文镜像、注入规则＋`MEMORY.md`、`dreaming` 手动入口与每晚定时、设置页、安装注册）；共享核心在 `%USERPROFILE%\.agents\software\ams\`，本包不实现业务规则。

已验证环境：DSH **0.4.0-rc.2**（Windows 桌面 profile `desktop`，Web GUI）。DSH 升级后若接口变化，照 `dsh-doc`/`dsh-upgrade-plugin` 重新核对。

## 安装（先完成仓库根 README 的第 1–3 步）

1. 确认已经：
   - 把仓库 `core/` **内容**复制到 `%USERPROFILE%\.agents\software\ams\`；
   - 把 `memoria-template/` 复制到 `%USERPROFILE%\.agents\memoria\`（已存在则绝不覆盖）；
   - 确认 `%USERPROFILE%\.dsh\` 与 `%USERPROFILE%\.agents\` 可读写。
2. 创建 DSH 宿主配置 `%USERPROFILE%\.dsh\ams\config.json`（没有就建，已有就改，不要覆盖别的宿主文件）：

   ```json
   {
     "memoria_path": "%USERPROFILE%\\.agents\\memoria",
     "models": {},
     "labels": { "user": "用户", "assistant": "搭档" }
   }
   ```

   - `memoria_path`：记忆实例目录；省略时默认 `%USERPROFILE%\.agents\memoria`；支持 `~` 与 `%USERPROFILE%` 展开。
   - `models`：Dreaming 各角色用哪个模型，键为 `analyzer`、`organizer`、`lead`（lead 是模型子代理，见 `core/prompts/lead.md`）；留空＝继承主会话当前模型（默认）。每项形如：

     ```json
     {
       "provider": "deepseek-account",
       "model": "deepseek-flash",
       "reasoning_effort": "low",
       "max_tokens": 8192,
       "pricing": { "input_cny_per_million": 4, "output_cny_per_million": 16, "cache_read_cny_per_million": 0 }
     }
     ```

     留空/省略某角色＝该角色子代理继承主理会话当前模型。`pricing` 只用于预算预估与报告里的费用估算；省略用默认 4 / 16 / 0 元每百万 token。配错模型 id 不会假装成功，会在失败明细里如实报错。
   - `labels`：原文里的说话人标签（只影响新写入的原文记录；改成通用 用户/助手 也可以）。
3. **把本目录 `interfaces/dsh/` 安装为 DSH 插件**：
   - 图形界面：**Plugins → Add plugin**，选本地目录 `interfaces/dsh/`；
   - 或由有 `plugin_manager` 权限的 agent 执行 `install_bundle`，`target` 传本目录绝对路径（本机为 `%USERPROFILE%\.dsh\projects\memory-system\ams\interfaces\dsh`）。
   - 成功后会看到：DSH profile 的 `package.json` 依赖里出现 `"ams": "link:…/interfaces/dsh"`、`dsh.profile.bundles` 含 `ams`；`%USERPROFILE%\.dsh\profiles\<profile>\node_modules\ams` 是指向本目录的目录联接（注册指针，别手改里面）。
   - 本机约定：源码真身在开源仓库 `interfaces/dsh/`；`%USERPROFILE%\.dsh\plugins-dev\ams` 也做成指向这里的联接（不另存副本）。
4. **重载/验收**：
   - 插件管理里让 `ams` 重新组合（本机可用 `plugin_manager action:set_plugin target:"include:ams" enabled:true`；`install_bundle` 首次安装会直接 `applied`）。实测若插件已启用且 `enabled:true` 返回 `changed:false`、改了宿主配置/核心文件后没生效，就依次调用 `enabled:false` 再 `enabled:true` 强制重载，或重启 DSH。
   - 打开 **Settings → AMS 记忆系统**：能看到「共享系统配置」「DSH 宿主配置」两张卡片和最近报告行；保存/刷新正常。Plugins 页应有「AMS 记忆系统」标题、简介、详情与图标。
   - **开一个新会话**：系统提示词里应出现「长期记忆（AMS）」整段规则、宿主接口提示、`### 当前记忆索引（MEMORY.md）` 及其内容。当前会话里装插件后热加载也可能立刻看到；但以新会话为准。
   - 检查 `%USERPROFILE%\.agents\memoria\Raw materials\会话原文\` 出现新会话的 `.md`，身份卡里有会话号、开始时间、来源入口 `dsh (desktop)`、实际模型、父会话号、工作目录；之后每条用户消息/搭档回复/工具调用与结果都会追加；用户发进对话的附件拷到 `Raw materials\图片|视频|PDF|其他\` 并在原文留链接。
    - **后台自愈/隐蔽性验收**：临时把 `memoria\MEMORY.md` 改名为 `MEMORY.md.bak`，开新会话 → 提示词里**不出现** `⚠️`/“缺失”/“已截断”等告警，仍有上一版可用索引（`Dreaming/MEMORY.md.last-good`），且 `MEMORY.md` 被安静恢复；验完改回。把 `MEMORY.md` 清空或写超限同理：后台安静恢复/瘦身，不向用户显示异常。删除 `ams\rules\usage.md` 会让插件激活失败标红（验完恢复）。
   - 新用户**只提醒一次备份**（见根 README 第 5 步）。

## 设置页与配置文件

- 设置页是**共享系统配置的唯一写入窗口**（`%USERPROFILE%\.agents\software\ams\config.json`：`nightly_time`、`budget_cap_cny`、`dreaming_host`），同时管理 DSH 宿主配置（`%USERPROFILE%\.dsh\ams\config.json`：`memoria_path`、`models.analyzer`/`models.organizer` 路由、`labels`）。每次打开/刷新现读磁盘，不缓存。
- **设置页显示模型配置项**（主人 2026-12-30 澄清：设置页显示、默认主会话、智能配置以后再说）：`/ams/config` 返回 `analyzerRoute`/`organizerRoute`/`models`；`POST /ams/config/host` 校验 `provider/model` 或留空（留空＝继承主理会话当前模型＝默认），保留未知字段与已有 `pricing`。
- 共享配置改动立即生效（定时器/工具每次现读）；`models` 下次 Dreaming 立即生效；`memoria_path` 与 `labels` 重载插件/重启 DSH 后生效（界面有提示）。
- 设置页接口（同源、需 `x-ams: 1` 请求头）：`GET /ams/config`、`POST /ams/config/shared`、`POST /ams/config/host`；由 Host 插件在 `webServer` 上注册；没有 `webServer` 的 headless 组合里插件其余功能照常。

## 开发与测试

- 无需构建，无第三方依赖：Host 入口 `index.js`（`export function apply(ctx)`，`inject = ['tools']`），Client 入口 `client.js`（`window.__ModuleLoader__.load({id:'ams', factory(require){…}})`，只 `require('react')`），包元数据见 `package.json`（`dsh.bundle.patch`、`dsh.client`、`exports`、`locale/*.json`、`icon.svg`、`docs/DETAIL.md`）。
- 核心模块通过 `createRequire(import.meta.url)` 从 `AMS_HOME`（默认 `%USERPROFILE%\.agents\software\ams`）同步加载 `lib/*.mjs`，所以**改完仓库 `core/` 要重新复制到安装位**再测本机 DSH；仓库单测直接读仓库 `core/`，不依赖安装位。
- 插件文件布局：
  - `index.js`：装配（读配置、严格加载规则、挂监听与注入、注册 `dreaming` 工具、设置路由、每晚定时）。
  - `lib/inject.mjs`：注入文本装配与 DSH 宿主接口提示。
  - `lib/mirror.mjs`：会话原文镜像（含附件拷贝、断点补写）。
  - `lib/dreaming-host.mjs`：把 `ctx.subagents.startActivation` 包成 `hostOps.runRole`，从子代理会话日志汇总 token 用量。
  - `lib/settings.mjs`：设置页数据读写/校验与 `/ams/config*` 路由。
  - `client.js`：设置页 React 组件（`settings.section` 槽，id `ams`，order 50）。
- 测试（仓库根执行）：

  ```text
  node --test interfaces/dsh/test/adapter.test.mjs interfaces/dsh/test/settings.test.mjs interfaces/dsh/test/install.test.mjs
  ```

  只用临时目录与虚构数据，不碰真实 `~/.agents/memoria`、`~/.dsh`。
- 调试：`ctx.logger.info/warn/error` 看 DSH 日志；`plugin_manager list_plugins` 找 `entryId`（本机 `include:ams`）后 `set_plugin` 重载；`cordis_inspect` 可查 `settings.section` 槽活注册；改 `client.js` 后刷新页面/重载插件即可（Client bundle 走 DSH HMR）。

## 已知限制（诚实清单）

- **图片不是上传原字节**：DSH 在接收入口就把图片规整（可能缩放/重编码为 8-bit sRGB PNG/JPEG/WebP/GIF）再存；本插件拷进 `Raw materials/图片/` 的是 DSH 存的那份规整副本，不是原始上传文件。通用文件（PDF/视频/其他）是原字节。
- **主会话/子代理会话的判定**：父会话号非空的会话（子代理、分叉）会镜像以追溯调用树；Dreaming 自动选材对所有会话一视同仁——**只收被普通笔记 `来源会话：<会话号>` 标注的会话（主会话与子会话同规则）**，没有笔记的会话不进自动整理；`side`/`rewind` 等若带父会话号也按此处理。
- **「结束」的操作定义**：DSH 会话没有正式关闭事件可等；不是 `running` 的主会话即视为已结束可整理。已整理会话续写新内容后，因原文字节数变化会在下一轮重新纳入（整份再分析一次）。
- **费用是估算**：DSH 不提供 CNY 账单；单价由宿主配置 `pricing` 提供，没配用默认价；实际费用以服务商账单为准。token 用量取子代理会话日志里的 `assistant/message.usage`。
- **子代理必须挂在真实在线会话下**：DSH 0.4.0-rc.2 拒绝把 `ctx.agents.create()` 的临时 Agent 当作子代理父级（`agent has no active runtime owner`）。手动 Dreaming 用发起它的会话作锚点；每晚优先挑一个空闲主会话、其次任一在线主会话；都没有时临时创建根 Agent（不标 `origin:'subagent'`）作锚点，用完释放并清理空原文。仍失败则在报告与日志里大声报（不会静默）；下一晚正常触发时会把欠着的会话补上。子代理被要求只返回最终回答、不给上级发消息；万一模型仍发了消息，它只会落到锚点会话，不影响结果汇总。
- **权限守门**：适配器用 `ctx.tools.guard` 拦 `write`/`edit`/`apply_patch`，按核心纯策略拒绝普通会话写 `Memory notes/` 之外的位置；Dreaming 与知识 wiki 建库角色按角色策略放行，并用 `ctx.tools.restrict` 禁用 shell/代码工具。普通主会话的 shell 工具不在本守门范围内（靠宿主沙箱/规则）。
- **知识 wiki 角色固定提示词（C-02 第 2 点）**：四个建库角色各有正本 `core/prompts/knowledge-{extractor,resolver,analyzer,organizer}.md`。主会话搭档当 lead、用通用子代理工具派工时，子代理先经历 `agent/created`、任务消息随后入箱；适配器在 `agent/inbox/inserted`（首次组装系统提示词之前）解析任务消息开头的 `AMS角色：<角色>；知识库：<库名>`：把对应固定提示词填好 `{{MEMORIA_PATH}}` 与 `{{KNOWLEDGE_LIBRARY}}` 挂成该子代理的 `ams:role` 系统段，并撤掉创建时误挂的通用 `ams:memory` 段、禁 shell/代码工具；`session/event` 与热重载补挂作兜底。角色子代理只拿角色规则，不共用普通会话 usage/MEMORY 注入；无标记普通子代理与主会话不变。
- **每晚定时依赖 DSH 进程在 `nightly_time` 后 10 分钟窗口内运行**；窗口外不补跑（设计如此：不做开机/唤醒补跑；下一晚正常整理会把欠着的会话自然纳入）。Web/Desktop 组合里插件常驻；若只用 CLI 跑完即退，自动整理不会触发。
- **设置页只管理常用项**：角色 `provider`/`model` 可在界面填写（留空继承主会话当前模型），角色单价 `pricing`、`reasoning_effort`、`max_tokens` 等高级字段直接改宿主配置文件（设置页会保留它们）。`memoria_path` 与 `labels` 改动需重载插件/重启 DSH。
- **知识 wiki 建库角色专用写入工具 `ams_write`**（`lib/guard.mjs`）：普通会话与 Dreaming 角色不使用；建库角色调用内置 `write`/`edit`/`apply_patch` 会被 `tools.guard` 拒绝并提示改用 `ams_write`。`ams_write({path, content})` 校验角色与路径后原子写＋立即读回校验，最多 3 轮，失败如实返回。
- **多宿主**：第一期只有 DSH 接口；`dreaming_host` 非 `dsh` 时本插件不触发定时、手动工具会提示去主理宿主。不设跨宿主锁或共享已整理账本（设计如此）。
- **知识 wiki**：核心备好建库指南 `core/prompts/knowledge-wiki.md`、四个建库角色固定系统提示词 `core/prompts/knowledge-{extractor,resolver,analyzer,organizer}.md`、确定性状态机 `core/lib/knowledge-build.mjs`（CLI `knowledge-start/batch/step/finalize/status`）、确定性 Python 检查正本 `core/bin/wiki_checks.py`（Node `sweep-stubs`/`lint-wiki` 为薄包装）；建库仍由搭档当 lead 按指南在对话里组织子代理完成（先当面请用户拍板 `schema.md` 与库名），任务消息只写本次范围并带 `AMS角色：<角色>；知识库：<库名>` 机械标记，角色规则由适配器自动挂固定提示词，不是一键按钮，也没有自动触发。
