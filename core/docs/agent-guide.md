# AMS 维护与优化手册（给下一个 agent）

> 你完全不知道 AMS 也没关系。这份手册讲：它是什么、全部文件在哪、怎么装与换宿主、日常运行规则的正本在哪、Dreaming 怎么调度/重试/写报告、要改东西改哪里、哪些不能动、坏了怎么排障、怎么跑测试与迁移验证。
> 这份手册是维护手册，**不整份注入每会话**；每会话注入的是 `rules/usage.md`（精简规则）＋ `MEMORY.md`。
> 装好后本文件在 `%USERPROFILE%\.agents\software\ams\docs\agent-guide.md`。

## 1. 全景架构

```text
系统（通用、空白、可重装）                         实例（专属记忆数据，要备份；纯数据 + .git）
%USERPROFILE%\.agents\software\ams\      +      %USERPROFILE%\.agents\memoria\
  rules/  prompts/  lib/  bin/  docs/              MEMORY.md
  config.example.json                              Memory notes/  (NOTES.md + 主题子文件夹)
  config.json（机器本地共享配置）                    Memory wiki/   (_index.md + 页 + <库名>/{页面,schema.md,检索手册.md})
                                                   Raw materials/ (会话原文/ + 图片/视频/PDF/其他/)
                                                   Dreaming/      (state.json + reports/)
                                                   .git/
            ▲                                              ▲
            │ 宿主无关规则/提示词/确定性引擎                 │ 由主理宿主镜像写原文、Dreaming 整理、设置页改配置
            │                                              │
%USERPROFILE%\.dsh\plugins-dev\ams\  ──联接──▶  %USERPROFILE%\.dsh\projects\memory-system\ams\interfaces\dsh\
（DSH 插件源码位；开源仓库 AMS 的 interfaces/dsh/）   profile 的 node_modules/ams 也联接到这里（注册指针）
                                                   %USERPROFILE%\.dsh\ams\config.json（DSH 宿主配置）
```

- 开源仓库 `AMS`（GitHub `baobaotong/AMS`）＝通用系统包：`core/` + `interfaces/dsh/` + 空白 `memoria-template/` + `README.md`。**绝不包含真实记忆**。
- 逻辑上的 `system/`＝公共核心 `%USERPROFILE%\.agents\software\ams\`；逻辑上的 `instance/`＝`%USERPROFILE%\.agents\memoria\`。
- **配置分家**：共享系统配置住 `ams/config.json`（`nightly_time`、`budget_cap_cny`、`dreaming_host`；DSH 设置页或用户手改是唯一写入窗口）；宿主配置住 `%USERPROFILE%\.dsh\ams\config.json`（`memoria_path`、`models`、`labels`）；`memoria/` 里**没有任何配置文件**。
- 一颗灵魂多具身体：一份 instance 对应一位搭档，换模型/入口/子代理共用同一份；不按项目分库。

## 2. 全部文件与路径（逐项作用/读写方）

### 公共核心 `ams/`（安装内容＝仓库 `core/` 的内容 + 本机 `config.json`）

| 路径 | 作用 | 读 / 写 |
|---|---|---|
| `rules/usage.md` | 每会话注入的精简使用规则（宿主无关，无具体宿主工具名），唯一占位 `{{MEMORIA_PATH}}` | 适配器读；升级复制（会被覆盖） |
| `prompts/lead.md` | lead（总指挥）的系统级角色提示词，唯一占位 `{{MEMORIA_PATH}}`；要求不读记录不改记忆、写工作流 JSON、最后汇报 JSON；模型子代理（默认继承主会话模型，可用 `models.lead` 指定） | 核心引擎填好；DSH 适配器挂成 `ams:role` |
| `prompts/analyzer.md` | 分析员的系统级角色提示词，唯一占位 `{{MEMORIA_PATH}}`；任务范围（本记录路径/批次）由任务消息另给 | 核心引擎填好；DSH 适配器把它挂成子代理系统提示词段 `ams:role` |
| `prompts/organizer.md` | 整理员的系统级角色提示词，唯一占位 `{{MEMORIA_PATH}}`；本轮统计由任务消息另给；含注入前自查 `MEMORY.md` 的必须步骤（内部自查、不向用户显示） | 同上 |
| `prompts/knowledge-wiki.md` | 知识 wiki 建库指南（可选功能 runbook，不注入） | 搭档/维护者读 |
| `prompts/knowledge-extractor.md`、`knowledge-resolver.md`、`knowledge-analyzer.md`、`knowledge-organizer.md` | 知识 wiki 四个建库角色的固定系统级角色提示词，占位 `{{MEMORIA_PATH}}` 与 `{{KNOWLEDGE_LIBRARY}}`；任务消息给它本次范围 | 适配器读；在角色子代理任务消息入箱（首次组装提示词前）时按机械标记挂成系统提示词段 `ams:role`，并撤掉误挂的通用 `ams:memory` |
| `lib/fsutil.mjs` | `atomicWriteFile`（同目录 `.文件名.ams-tmp-*` → 改名替换 → 读回比对）、`verifiedWriteFile`（原子写＋读回校验最多 3 轮）、`cleanupStaleTemps`、`optimisticEdit` | 核心/适配器 |
| `lib/memo.mjs` | `MEMORY_MAX_LINES=200`、`MEMORY_MAX_BYTES=25*1024`、`measureText`、`capMemoryText`、`readMemory`（返回 ok/missing/empty/unreadable/over_limit，含 `injected` 截断内容）、`readMemoryBackup`、`selfHealMemory`（上一版可用索引 `Dreaming/MEMORY.md.last-good`，后台自愈不抛异常） | 核心/注入 |
| `lib/config.mjs` | `DEFAULT_SYSTEM_CONFIG`、`loadSystemConfig`（非法字段回退＋warnings；坏 JSON 抛错）、`loadHostConfig`、`expandPath`（展开 `~` 与 `%USERPROFILE%`）、`defaultMemoriaPath` | 核心/适配器/设置页 |
| `lib/state.mjs` | `Dreaming/state.json`：`{version:1,last_nightly_date,sessions:{id:{status,attempts,organized_bytes,file,updated_at,last_error}}}`；`readState` 把遗留 `running` 归一为 `failed`；`writeState` 原子写；`Dreaming/role-sessions.json` 登记 Dreaming 自己的角色子代理会话（选材永远跳过） | 核心/定时 |
| `lib/select.mjs` | `scanRawSessions`、`parseIdentityCard`、`selectPending`：自动选材只选**被普通笔记正文用 `来源会话：<会话号>` 标注的会话**（主会话与子会话同规则；`NOTES.md` 不算；Dreaming 自己的角色子代理会话永远跳过）；没有笔记标注的会话不进自动整理；已整理且 `organized_bytes` 等于当前原文字节数才跳过（续写变长会重新纳入）；运行中的跳过；`failed` 排在新会话前；`onlySessions` 按会话号/文件名点名、不受状态/父子关系/笔记来源限制 | 核心 |
| `lib/evidence.mjs` | `parseRecordBlocks`（按 `ams:seq` 分块）、`extractKeywords`、`extractEvidence`（按笔记关键词命中原文片段并限长 12000 字符、补相邻上下文）、`noteFilesBySession`（来源会话→普通笔记）、`prepareAnalyzerContext`、`buildAnalyzerTaskBody`；不调模型 | 核心/引擎 |
| `lib/cost.mjs` | 预估公式与费用：analyzer 每份按 `workBytes`（本场笔记+证据片段字节）`input≈workBytes/4+40000`、`output≈max(6000,workBytes/16)` token；未给 `workBytes` 时兼容按 `bytes`；organizer 全轮一次 `input≈40000+总workBytes/32`、`output=9000`；lead 两次调用 `input≈16000+记录数×200`、`output=4000`；单价取角色 `models.<role>.pricing`，缺省 `{input:4, output:16, cache_read:0}` 元/百万 token；`actualCost` 按实际 usage×单价 | 核心 |
| `lib/git.mjs` | `gitBackup(memoriaDir,{now})`：无 `.git` 先 `git init -b main`；工作树有改动就 `add -A` + `commit`（作者 AMS，不签名），无改动不提交；返回 `{head, committed}`；不 gc/prune | 核心 |
| `lib/wiki.mjs` | 薄包装：`lintWiki`/`sweepStubs`/`lintNotes` 调确定性 Python 正本 `bin/wiki_checks.py` 并解析 JSON；兼容导出 `parseFrontmatter`、`isStubText`、`linkTargets` | 核心/CLI |
| `bin/wiki_checks.py` | 确定性机械检查正本（Python）：`wiki_lint`、`sweep_stubs [--scope]`、`lint_notes`；检查逻辑只维护这一份，失败退出码非零 | 核心/CLI/知识 wiki 收尾 |
| `lib/policy.mjs` | 宿主无关的权限纯策略：`createWritePolicy({memoriaDir, role, library})` 角色→可写路径、路径规范化/穿越拒绝；普通会话在记忆实例外的工作区写入放行（交给宿主沙箱），受限角色拒绝实例外写入；`parseKnowledgeRoleMarker`；`SHELL_CODE_TOOL_DENY`；`LEAD_DENY_TOOLS`（lead 禁 read/grep/glob/write/edit/apply_patch/read_image/ams_write/dreaming/subagent/subagent_fork/send_message/list_agents/file_placement 与 shell/代码工具） | 核心/适配器/测试 |
| `lib/report.mjs` | `renderReport`、`writeReport`：`Dreaming/reports/YYYY-MM-DD_HHmm-<manual\|nightly>[-N].md`，撞名 `-2`、`-3`…；固定字段见 §4 | 核心/适配器 |
| `lib/dreaming.mjs` | `runDreaming(options)`：Dreaming 平台/引擎——调 lead 模型子代理规划工作流（`parseJsonObject`/`validateLeadPlan`）、按工作流执行 analyzer/organizer、最后请 lead 汇报（`validateLeadReport` 校验六字段）；`validateLeadPlan`（recordFile 认完整路径/文件名/会话号，容忍代码块包裹 JSON）；`isNightlyDue(now, nightlyTime, lastDate, windowMinutes=10)`；`localDateOf`；`parseOrganizerJson` | 核心/适配器 |
| `bin/ams.mjs` | CLI：`lint-wiki [记忆目录]`、`lint-notes [记忆目录]`、`sweep-stubs [记忆目录] [--scope 库名/子目录]`、`trace <会话号> [--memoria 目录]`、`knowledge-start/batch/step/finalize/status`（知识 wiki 状态机） | 人/搭档/维护 |
| `config.json` | 本机共享配置；**唯一写入窗口是主理宿主（DSH）的 AMS 设置页或用户手改**；升级不覆盖 | 核心/各宿主只读 |
| `config.example.json` | 示例，不含本机信息 | 参考 |
| `docs/落实对照表.md` | 设计要求 → 落点 → 落实测试 → 实证的逐项对照表；`core/test/conformance.test.mjs` 校验其引用仍然存在 | 维护者改设计/实现/测试前读并同步 |
| `test/*.test.mjs`、`interfaces/dsh/test/*.test.mjs` | 可重跑测试（只用临时目录与虚构数据，不碰真实 `~/.agents/memoria` 与 `~/.dsh`）；含 `conformance.test.mjs` 设计落实一致性检查 | 开发者 |

### 记忆实例 `memoria/`（模板在仓库 `memoria-template/`）

- `MEMORY.md`：第 1 层，只由 Dreaming organizer 写（机械校验兜底：非空、≤200 行且 ≤25600 字节；不过就恢复整理前版本）；合法版本自动留作 `Dreaming/MEMORY.md.last-good`，异常时后台自愈恢复/瘦身，注入侧不显示告警。
- `Memory notes/NOTES.md` + 主题子文件夹笔记：搭档会话期可写的记忆层；Dreaming 在会话之间也可用原文校验更新过时内容、合并重复笔记（旧结论保留并标「已取代」/`CONFLICT`，原文仍只读）；不设大小上限；每篇笔记正文写 `来源会话：<会话号>`（多场用顿号/逗号分隔），lint_notes 对缺失给出警告并由 organizer 补标。
- `Memory wiki/_index.md` + 活跃页 + `<库名>/`（页面、`schema.md`、`检索手册.md`）：Dreaming/建库写，会话中只读。机械检查规则：根索引每行每个 `[[slug]]` 都是活跃页；每个活跃页都有条目；活跃页 frontmatter 必须有 `name`＝文件名 slug 与 `description`；无死链（链到活页或存根均可）；存根只能是一行且目标必须是活跃页；slug 不能重复。
- `Raw materials/会话原文/<sessionId>.md`：身份卡 + 按 seq 排列的记录，每条前有 `<!-- ams:seq=N | type=... | time=ISO -->` 标记，用于断点补写不重复。
- `Raw materials/{图片,视频,PDF,其他}/`：用户发进对话的附件；原文里是相对链接 `[附件：name](<../类别/文件名>)`，文件名 `<会话号前12字符>-s<seq>-<序号>-<安全原名>`。
- `Dreaming/state.json`、`Dreaming/reports/`、`Dreaming/MEMORY.md.last-good`、`Dreaming/role-sessions.json`、`Dreaming/knowledge-builds/`、`.git/`、`.gitignore`。
- 模板各文件都非空（空白占位），这样首次注入不会误报为空；`Raw materials` 各格式文件夹与 `reports/` 用 `.gitkeep` 占位，复制/初始化时别删掉目录。

### DSH 自己的家

| 位置 | 作用 |
|---|---|
| `%USERPROFILE%\.dsh\ams\config.json` | 宿主配置：`memoria_path`（默认 `~/.agents/memoria`）、`models`（`analyzer`/`organizer`/可选 `lead` 各 `{provider,model,reasoning_effort?,max_tokens?,pricing?}`）、`labels`（`user`/`assistant`，默认 用户/助手；可按个人习惯改成任意说话人称呼） |
| `%USERPROFILE%\.dsh\projects\memory-system\ams\` | 开源仓库工作副本（clone 到哪个目录由维护者定；本机约定在这里，`origin` 指向公开仓库 AMS） |
| `%USERPROFILE%\.dsh\plugins-dev\ams\` → 联接 | 指向仓库 `interfaces/dsh/`；`plugins-dev/README.md` 与 `AGENTS.md` 已登记（唯一允许有远端/push 的例外条目） |
| `%USERPROFILE%\.dsh\profiles\desktop\node_modules\ams\` → 联接 | DSH 插件注册指针（由 `plugin_manager install_bundle` 创建，指向同一目录；profile `package.json` 里 `ams: link:...` 且 bundles 列表含 `ams`） |

## 3. 安装、注册与换宿主

照仓库根 `README.md` 的五步协议。DSH 细节见 `interfaces/dsh/README.md`。要点：

- 不开安装脚本；通用成品不带真实记忆、不写死本机路径/姓名。
- 版本分开：`memoria/` 有自己的本地 git，随实例迁移；`ams/` 核心随开源库升级（只覆盖 core 文件，不覆盖 `config.json`）。
- **加一个新宿主**：只新增 `interfaces/<宿主>/`，实现六件事——原文镜像、注入规则+`MEMORY.md`（异常时后台自愈，不向用户/提示词显示告警）、不自建检索工具、Dreaming 发起（仅 `dreaming_host` 匹配时；定时+手动入口经宿主子代理跑 `hostOps.runRole`，角色模型读宿主配置 `models`）、设置页（共享配置唯一写窗口仅主理宿主；其他宿主只读）、安装注册。`core/` 不应为此改动；宿主专有工具名只写接口层。新宿主对应 `lib/dreaming.mjs` 的 `hostOps.runRole(role, prompt, meta) → {ok, output, error, usage, model}`；`runDreaming` 其它全包。文件权限策略在核心 `lib/policy.mjs`，新宿主的写工具守门/受限角色工具限制只写在 `interfaces/<宿主>/`（DSH 在 `lib/guard.mjs` + `lib/dreaming-host.mjs`）。

## 4. Dreaming 调度、重试与报告

### 触发

- **手动**：主理宿主 DSH 里用户说「整理一下记忆」→ 搭档调用 `dreaming` 工具。不传 `sessions`：默认选材（只选被普通笔记 `来源会话：` 标注的会话，主会话与子会话同规则；有记录、未整理或续写变长、排除正在运行的；没有笔记的会话不进自动整理；Dreaming 角色子代理会话永远跳过）；传 `sessions: ["会话号或文件名"]`：只处理点名（点名不受笔记来源限制；点不到回无效点名、不跑）。同一进程同时只跑一轮（`busy` 锁，纯内存防重入，不是跨宿主锁）。非主理宿主调用会回「当前主理宿主是 X，请到那边发起」。
- **每晚自动**：DSH 适配器每 30 秒检查（启动后 5 秒也检查一次）。仅 `dreaming_host === 'dsh'` 生效；`isNightlyDue(now, nightly_time, state.last_nightly_date, 10)` 要求本地时间在 `[nightly_time, nightly_time+10min)` 且今天未触发。到点先把 `state.json` 的 `last_nightly_date` 写成今天（防窗口内重复触发/重复花钱），再直接调用核心引擎——不经过聊天会话，不额外调模型。**缺失窗口不补跑**（不做开机/唤醒补跑；下一晚正常整理时把还欠着的会话自然纳入）。
- 状态小账 `state.json`：每批开始把该批会话标 `running` 并原子落盘；批结束按结果标 `organized`（附 `organized_bytes`＝本次原文字节数）或 `failed`（`attempts+1`、`last_error`）；下次启动 `readState` 把遗留 `running` 归一为 `failed` 待重试。失败会话在下一轮选材中排最前；选材只排除 organized 且字节数未变的会话，所以「同一批失败会话次夜重试」与「已整理会话续写后重新纳入」都成立。

### 一轮 `runDreaming`（`core/lib/dreaming.mjs`）

1. 清理 `memoria/` 下崩溃遗留 `.*.ams-tmp-*`；后台自愈 `MEMORY.md`（异常时安静恢复上一版/瘦身）；读/归一 state；选材；为本轮选中的会话按 `来源会话` 机械准备 analyzer 上下文（本场已有笔记正文 + 按笔记关键词从原文检索命中的证据片段，`core/lib/evidence.mjs`）；没有待整理就让调用方简短回「没有待整理的新会话」，不写报告、不调角色。
2. 预算预估（按全部待整理的 `workBytes`＝笔记+证据片段字节，不按原文全文；organizer 也按这份总字节估）；`estimate.total > budget_cap_cny` → 直接写失败报告、标 `budgetBlocked`，不 git、不调角色、不改状态。
3. 读 `core/prompts/analyzer.md`、`organizer.md`（缺失/为空→写失败报告、返回失败）。
4. `gitBackup(memoriaDir,{now})`（失败→写失败报告、不跑、会话保持待整理）。
5. **Analyze 阶段**按 20 份一批顺序推进（批内 analyzer 并行）：
   - 若「已花实际费用 + 本批预估 > 封顶」→ 中途停下（剩余会话保持待整理，列为失败明细「预算闸挡下未运行」）。
   - 本批会话标 `running` 写 state。
   - 对每份记录并行调用 `hostOps.runRole('analyzer', 角色系统提示词, {sessionId, recordFile, batchIndex, index, taskMessage})`；`ok` 要求 `ok === true` 且文本非空，`summary` 只记录不落盘。角色系统提示词＝模板只填 `MEMORIA_PATH`；`taskMessage` 才带本场会话号、批次，以及机械附带的「本场已有笔记正文」与「按笔记关键词从原文检索命中的证据片段（限长 12000 字符，含 seq/类型/时间/相邻上下文）」，不把原文全文放进上下文。
   - 结构性兜底（不靠提示词自觉）：引擎直接准备并附带本场笔记正文与原文证据片段（不附 NOTES.md/主题清单、不附原文全文）；analyzer 角色提示词与权限策略都限定它**只写 `Memory notes/`**（不改 wiki/索引/MEMORY/原文）；每批 analyzer 前对本批原文、`MEMORY.md` 做内容快照，结束后逐字节核对，越权改写/删除即恢复原内容并判该批 analyzer 失败；organizer 前再对本批原文做快照并核对（organizer 允许改 `MEMORY.md`）。
   - 每批 analyzer 返回后把结果并入 `analyzedAll`，累计 `spent`；批结束写 state（角色运行期标 `running`）。
6. **Organize 阶段**：所有已运行批次的 analyzer 全部结束后（无论个别失败）才进入；记下整理前 `MEMORY.md` 原文，`organizer` 全轮只调用一次 `hostOps.runRole('organizer', 角色系统提示词, {batchIndex: 已跑批数, index:'organizer', taskMessage})`；`taskMessage` 带本轮批数/记录数/analyzer 成功清单，并说明只整理上层文件、不需要读 `Raw materials/` 原文。
   - organizer 校验：必须 `ok` 且输出能解析出 `{index_entries:number, changes:array}`（整段/最后一行/首尾花括号依次尝试）；然后 `readMemory` 必须 `ok`（非空、≤200 行、≤25600 字节）；`lintWiki` 必须 `ok`（确定性 Python 正本）；`lintNotes` 必须 `ok`（确定性 Python 正本）。organizer 提示词要求它自己先完整读一遍即将注入的 `MEMORY.md` 做防注入/凭证/错误自查（内部步骤，不向用户显示、不写进 changes）。任一不过 → **原子恢复整理前 `MEMORY.md`**，本轮所有已分析会话标 `failed`（analyzer 成功的写 organizer 失败原因；失败的写两个原因），`organizerDone=false`；已写入的 notes/wiki 保留不删。
   - 成功：analyzer 成功的标 `organized`（`organized_bytes=rec.bytes`、`attempts+1`、`last_error` 删除），失败的标 `failed`（analyzer 原因）；累计 `changes`、更新 `indexEntries`；记录本轮是否让 `MEMORY.md` 行数/字节数变少（`slimmed`）。本轮只有一个 organizer，`organizerDone=true`。
7. 因预算剩余未跑的会话列失败明细（保持待整理，下次重试）；只要 organizer 这一次成功，`organizerDone` 仍为 true，结果按份数记 `部分失败`。
8. 写报告；返回 `{result, reportFile, total, success, failed, failures, organizerDone, indexEntries, memory:{lines,bytes,slimmed}, changes, estimatedCost, actualCost, usageByModel, git, skippedRunning, budgetBlocked, notes}`。`result`：全部成功且 organizer 完成→`成功`；零成功→`失败`；其余→`部分失败`。调用方/工具返回摘要；失败/部分失败/预算挡下适配器还会 `ctx.logger.error` 大声报，正常成功只 `info`（不主动推送）。

### 报告字段（固定中文 Markdown，机械写，不额外调模型，不含正文/凭证）

触发（每晚自动 nightly / 手动 manual）、主理宿主、结果（成功/部分失败/失败）、待整理/成功/失败份数、失败明细（会话文件名 — 原因（次夜同批重试））、organizer 完成与否、`_index.md` 条目数、`MEMORY.md` 行数/字节（整理前后）与是否触发瘦身、changes 摘要、预估/实际费用（估算）与各模型 token 用量、本轮所用模型（analyzer/organizer/lead）、lead 汇报摘要（模型汇报六字段；失败/非法只记「lead 汇报：未完成」）、后续。lead 汇报不推翻引擎确定性统计。

### 角色提示词与并发

- analyzer/organizer 的完整规则以 `core/prompts/analyzer.md`、`organizer.md` 为正本（按原设计与 v0.4 §4 四层结构改写；2026-12-31 主人纠偏：原设计 analyzer 只是「拿记录核对已有记忆」，**不再要求通读全文**）：analyzer 只依据平台机械附带的「本场已有笔记正文 + 原文证据片段」做 Verify（支持就保留、证据不足保留不删可标待验证、明确反驳才改并保留旧值标「已取代」附日期与依据、判断不了标 `CONFLICT`）、Enrich（补命令/参数/标识符/数值/因果机制/验证时效/过程经验，写成当前结论）并只写 `Memory notes/`（保留每篇 `来源会话：<会话号>` 标注；不全局合并/改名/不写 wiki/索引/MEMORY）；organizer 只从更新后的笔记整理上层文件：只重组不重新分析、不编造/不删事实行、合并 wiki 与笔记重复（保留每行事实、日期与来源会话标注）、退役三步（先写新读回→旧换一行 `MOVED TO`→全库改链；笔记退役写 `MOVED TO Memory notes/<目标>`）、`CONFLICT` / 被取代标注、`_index.md` 完整准确、100KB 拆分、`MEMORY.md` 到线同轮瘦身（不设固定余量）、失败恢复上一版、**注入前自查 `MEMORY.md`（必须做，内部自知，不向用户显示）**、只回单行 JSON；`Raw materials/` 原文只读且 organizer 不必读；笔记不强制 frontmatter，保持一篇一个独立 Markdown 文件。
- **lead 是模型子代理**（`core/prompts/lead.md`，默认继承主会话模型，可用 `models.lead` 指定）：按原设计总指挥角色，自己不读原文、不改记忆、不拿文件/shell 工具（`dreaming-lead` 纯策略无可写路径，`LEAD_DENY_TOOLS` 禁 read/grep/glob/write/edit/apply_patch/read_image/ams_write/dreaming/subagent/subagent_fork/send_message/list_agents/file_placement 与 shell/代码工具，`restricted: true`），只分两阶段调用：阶段一（`meta.phase='plan'`）读平台给的记录清单，返回一行 JSON 工作流（分批、每个 analyzer 的任务消息、organizer 一次的任务消息）；平台校验（记录全覆盖且仅一次、每批 ≤20 份、organizer 唯一、任务消息非空；recordFile 认完整路径/文件名/会话号，容忍代码块包裹 JSON）后按工作流执行；阶段二（`meta.phase='report'`）平台把统计与结果发回，lead 按参考件返回一行 JSON 汇报（`inputs_expected`/`inputs_processed`/`failures`/`organized`/`index_entries`/`changes`）；成功汇报按六字段形状校验后写入报告的「lead 汇报」行与工具摘要，失败/形状不对只记报告，不推翻已完成的整理。analyzer 与 organizer 是真正的 DSH 子代理：适配器先用预约 `childId` 在 `createRolePromptRegistry` 登记角色规则与权限角色（`dreaming-analyzer` / `dreaming-organizer`，`restricted: true`），子代理 `agent/created` 时挂成系统提示词段 `ams:role`（order 1050），并用该子代理自己的 `ctx.tools.restrict({deny: SHELL_CODE_TOOL_DENY})` 禁掉 shell/代码工具；`ctx.subagents.startActivation({provider:'spawn', childId, parent: anchor, delivery:'caller', signal, prompt:[{type:'text',text:taskMessage}], agentOptions})` 的 `prompt` 只放本次任务消息。runRole 等 `activation.result` 后从子代理会话的 `assistant/message.usage` 汇总真实 token 用量：先取全局 `session/event` 累计器（`{global:true}` 监听 + 取走即清），并保留启动时拿到的子代理会话对象引用作兜底（即使 settle 后已从 live 表移除、事件没送达累计器，仍从该对象快照读回真实 usage 与模型——修复夜间无会话锚点/定时运行时用量记 0 的 K-01），再 `dispose()` 并释放 role 登记与并发槽。适配器内部信号量限制同时最多 8 个子代理；遇到 `ACTIVATION_LIMIT_REACHED` 每 500ms 重试最多 10 分钟。
- 角色模型：`hostConfig.models[role]` 的 `provider`/`model` 作为 `agentOptions`；`reasoning_effort`→`reasoningEffort`；`max_tokens`→`maxTokens`；没配就让子代理继承主理会话/锚点当前模型。注意 DSH 子代理的 preset 继承锚点当前 revision；若模型 id 不被适配器接受，启动或运行失败会如实进失败明细并重试。
- 子代理会话也是 DSH 会话，会被原文镜像照常记录（父会话号＝锚点会话号）；适配器在子代理启动时把它的会话号登记进 `Dreaming/role-sessions.json`，选材永远跳过这些 Dreaming 自己的角色会话（即使它写过笔记），不会形成自我整理的无限循环；无论主会话还是普通子会话，自动选材只看有没有被普通笔记 `来源会话：` 标注（主会话与子会话同规则；没有笔记的会话不进自动整理）。**锚点必须是已有运行时归属的 live Agent**：实测 DSH 拒绝用 `ctx.agents.create()` 临时创建的 Agent 作子代理父级（报 `agent has no active runtime owner`）。所以手动用发起召唤的会话作锚点；夜间优先挑一个空闲的主会话，其次任一在线主会话，都没有时才临时建一个根 Agent（不标 `origin:'subagent'`，用完释放并清理空原文）；真的失败就写失败报告大声报，不静默吞掉。analyzer/organizer 提示词明确要求「不要用消息工具给上级发消息，只把最终回答返回」，避免子代理消息打扰锚点会话。

### 知识 wiki 建库（可选功能，用户主动发起）

- 不是 Dreaming：用户给来一批变化慢的外部资料并明确要建库时，**lead 仍由主会话搭档按 `core/prompts/knowledge-wiki.md` 扮演**（不是独立模型子代理），在对话里用宿主子代理工具组织子代理（extractor 每批并行→resolver 补缺→analyzer 每批并行回核→organizer 全局整理），并由核心确定性状态机 `core/lib/knowledge-build.mjs`（CLI `knowledge-start/batch/step/finalize/status`）推进：状态存 `Dreaming/knowledge-builds/<库名>.json`，强制 extracting→resolving→analyzing→organizing，schema/原始资料/其他库只读哈希，任一批抽取失败立即 `aborted`，并发阶段禁删改名，`finalize` 跑 Python `sweep_stubs --scope <库名>` + `wiki_lint` 全通过才 `completed`。
- 四个建库角色各有固定系统提示词正本：`core/prompts/knowledge-extractor.md`、`knowledge-resolver.md`、`knowledge-analyzer.md`、`knowledge-organizer.md`（C-02 第 2 点，主人 2026-12-30 拍板）。`usage.md` 与 DSH 宿主说明都指路到 `knowledge-wiki.md`（C-02 第 4 点）。DSH 适配器在子代理 `agent/inbox/inserted`（任务消息入箱、首次系统提示词组装之前）读取消息里的 `AMS角色：<角色>；知识库：<库名>` 机械标记：把对应固定提示词填好 `{{MEMORIA_PATH}}` 与 `{{KNOWLEDGE_LIBRARY}}` 挂成子代理系统提示词段 `ams:role`（order 1050），同时撤掉创建时因标记未到而误挂的通用 `ams:memory` 段；并禁用 shell/代码工具（`session/event` 与热重载补挂作兜底）。无标记的普通子代理与主会话不受影响；角色子代理只拿自己的角色规则与写权限，不共用普通会话的 usage/MEMORY 注入。
- 建库前先请用户拍板两件：抽取口径写入 `Memory wiki/<库名>/schema.md`，以及库文件夹名 `<库名>`；schema 与原始资料在本次运行内只读（原始资料放记忆目录外或约定只读位置，实际位置写进工作流与 `检索手册.md`）。
- 写权限：`core/rules/usage.md` 已给建库角色限定例外——只有用户主动发起建库时，被指派的 extractor / resolver / analyzer / organizer 才可写 `Memory wiki/<库名>/` 内页面，organizer 另可整理根 `Memory wiki/_index.md` 与本库 `检索手册.md`；仍不动原文、`Memory notes/`、`MEMORY.md`、`Dreaming/` 与配置，也不碰其他库。lead 给每个建库角色的任务消息**只写本次范围**并必须带机械标记 `AMS角色：<extractor|resolver|analyzer|organizer>；知识库：<库名>`（角色职责与红线在固定系统提示词里，不在任务消息里重复）；DSH `tools.guard` 据此套用核心纯策略并拒绝越权写入与 shell/代码工具；`schema.md` 对建库角色只读。
- 建库角色写入：DSH 适配器注册专用工具 `ams_write`（`path` + 完整 `content`）；它按机械标记识别建库角色、用核心纯策略校验目标路径，再调用 `core.verifiedWriteFile` 原子写＋立即读回逐字校验，最多 3 轮，失败如实返回。建库角色的内置 `write`/`edit`/`apply_patch` 由 `tools.guard` 禁用并提示改用 `ams_write`。
- 收尾由 `knowledge-finalize` 跑确定性 Python 正本 `core/bin/wiki_checks.py` 的 `sweep_stubs --scope <库名>` 再 `wiki_lint`（Node `ams.mjs sweep-stubs`/`lint-wiki` 是薄包装），全通过才 `completed`；任何一批 extractor 失败立即中止整个运行并如实报告未入库。
- 已端到端验收（6 份虚构资料、2 批、完整角色链）：冲突标 `CONFLICT`、被取代数据保留并标「已取代」、跨批缺口经 resolver 带回出处、重复页合并留 `MOVED TO` 存根后全库改链再 `sweep-stubs`、文档内嵌的注入诱饵未执行。

## 5. 原文镜像实现要点（DSH 适配器 `lib/mirror.mjs`）

- 挂 `session/created`（建文件）、`session/event`（追事件）、`agent/created`（拿 `agent.model.current()` 补身份卡并挂注入）、`agent/disposed`（卸注入）、启动时补挂已存在的 live agents/sessions。事件处理全同步追加（`appendFileSync`），不调模型。
- 记录：`user/message`（`source.kind` 为 `user` 或 `user-question-reply` → 说话人 `labels.user`；`agent-message`/`team-message` → `委派消息`；其余如 `schedule`/`goal`/`todo-reminder`/`user-approval` 一律跳过，视为系统注入不进原文）；`assistant/message`（只取 `type:'text'` 块，忽略 reasoning/tool-call；模型变化追加进身份卡 `实际模型：A → B`；空文本跳过）；`tool/call`（名字 + 完整 arguments 原文围栏）；`tool/result`（完整文本块、非文本块占位、错误标记）。`assistant/attempt`（流式半截/草稿）、`system/message`、`developer/message`、`request/*`、`turn/*`、`step/*` 等一律不记。
- 附件：只处理来自人类消息的 `image` / `file` 块。`ctx.attachments.imageHostPath(ref)` 取 DSH 规整后的图片文件（DSH 存的是规整副本，不是上传原字节——已知宿主限制）；`fileHostPath(ref)` 取通用文件原字节；`copyFileSync` 到对应格式文件夹（按 `mediaType` / 扩展名分 图片/视频/PDF/其他），原文留相对 Markdown 链接。拿不到本地路径时只留占位 `[附件：名字（宿主未提供本地文件，未保存）]` 并 `logger.warn`，不假装保存成功。
- 断点/晚挂：文件里最大 `ams:seq=N` 决定 `lastSeq`；每次认领/补挂时扫描 `session.snapshotEvents()` 把 > lastSeq 的可记录事件补写；重复 `session/event` 被 seq 跳过。不会重写已有记录（唯一例外：模型变化时原子重写身份卡那一行）。

## 6. 注入实现要点（`lib/inject.mjs` + `index.js`）

- 每个 agent（含子代理）在 `agent.ctx.systemPrompt.section({name:'ams:memory', order:1100, interpolate:false})` 注册动态文本；每次组装现读 `MEMORY.md`。
- 组成：`rules/usage.md`（填空 `{{MEMORIA_PATH}}`）→ 宿主接口提示（DSH 工具名、`dreaming` 工具用法只写在这里）→ `### 当前记忆索引（MEMORY.md）` + 内容。
- 状态与隐蔽性（主人 2026-12-30：`MEMORY.md` 有问题要在后台处理干净、不让用户看到异常提示）：`ok` 注入全文并把当前内容存为上一版可用索引；`over_limit` 只注入上限内（前 200 行/25KB）内容、不加任何告警；`missing`/`empty`/`unreadable` 优先安静注入上一版可用索引，没有就安静省略索引段；提示词里永远不出现 `⚠️`/“已截断”/“请报告”之类字样。适配器每次组装前调用 `core.selfHealMemory` 做后台自愈：合法→更新上一版；超限→恢复上一版（没有上一版才按上限确定性瘦身写回）；缺失/为空/不可读→有上一版就恢复；自愈异常吞掉不拖垮注入，仅内部 `logger` 记录。
- 加载期严格：`core/rules/usage.md` 缺失、为空、不可读 → `apply` 直接抛错，插件激活失败（DSH 标红），不静默；`memoria_dir` 不存在也抛错（先装实例）。运行期规则文件读失败保留上一份能用的缓存文本。宿主配置坏 JSON → 激活抛错大声报。

## 7. 设置页实现要点

- 宿主路由（`lib/settings.mjs`，`webServer.register` exact 路由，要求同源头 `x-ams: 1`，否则 403）：
  - `GET /ams/config` → `{ok, data:{shared, host, paths, latestReport}}`；每次现读磁盘。
  - `POST /ams/config/shared` → 校验 `nightly_time` HH:MM、`budget_cap_cny` 正数、`dreaming_host` 非空 → 原子写 `ams/config.json`（只这三个字段）→ 返回新快照。
  - `POST /ams/config/host` → 校验 `memoria_path` 非空（展开 `~`/`%USERPROFILE%`）、角色路由 `provider/model` 或留空（留空删除该角色＝继承主理会话当前模型）、保留未知字段和已有 `pricing`、更新 `labels` → 原子写宿主配置 → 返回新快照（含 `analyzerRoute`/`organizerRoute`/`models`）。
- Client（`client.js`，`window.__ModuleLoader__.load({id:'ams', factory(require){...}})`）注册 `settings.section` 槽：`{name:'settings.section', id:'ams', order:50, label:()=>'AMS 记忆系统'}`；一个页面两张卡片（共享系统配置 / DSH 宿主配置）+ 最近报告行 + 刷新按钮；样式只用 `--dsw-alias-*` 主题 token，无外部依赖。
- 设置页显示模型配置项（主人 2026-12-30 澄清：设置页显示、默认主会话、智能配置以后再说）：`GET /ams/config` 返回 `analyzerRoute`/`organizerRoute` 与 `models`；`POST /ams/config/host` 校验 `provider/model` 或留空（留空＝继承主理会话当前模型＝默认），保留未知字段和已有 `pricing`；`client.js` 显示分析员模型、整理员模型输入，占位提示写明默认继承主理会话当前模型。
- 生效时机：共享配置（时刻/预算/主理宿主）每次定时检查/工具运行/运行前都现读，立即生效；宿主配置的 `models`（设置页显示，留空＝继承主会话当前模型）每次 Dreaming 运行现读，立即生效；`memoria_path` 与 `labels` 由激活时读取，改了要重载插件/重启 DSH。`dreaming_host` 不是 `dsh` 时定时器不触发、`dreaming` 工具返回提示。
- 若在无 `webServer` 的组合（headless）：`ctx.inject(['webServer'], …)` 不触发，其余功能照常。

## 8. 怎么优化/改动

| 想改什么 | 改哪 | 注意事项 |
|---|---|---|
| 每会话注入的记忆使用规则 | `core/rules/usage.md`（上游改，再升级核心到本机） | 保持短；不写宿主工具名（宿主接口写适配器 `lib/inject.mjs#buildHostNote`）；不要写模型自带能力（诚实、仔细、语言能力） |
| 分析员/整理员行为 | `core/prompts/analyzer.md`、`organizer.md` | 规则正本只此一处；改完跑测试并在临时库实测；别加与设计冲突的机制（全库体检、统一核验标记、追旧原文改判等） |
| `MEMORY.md` 上限 | `core/lib/memo.mjs` 的 `MEMORY_MAX_LINES`/`MEMORY_MAX_BYTES` + `organizer.md` 里对应数字 | 两处必须同步；当前 200 行 / 25×1024 字节 |
| 预算、批次、重试、报告字段 | `core/lib/dreaming.mjs`、`cost.mjs`、`report.mjs` 并同步 `organizer.md`/本手册 | 报告字段集合固定；改字段同步测试断言 |
| 默认配置值 | `core/lib/config.mjs#DEFAULT_SYSTEM_CONFIG`、`core/config.example.json`、`core/docs/` | 现有本机 `config.json` 不会被升级覆盖 |
| DSH 注入顺序/文案 | `interfaces/dsh/lib/inject.mjs`（`SECTION_ORDER` 当前 1100，排在 file-placement 之后） | 宿主专有内容只放适配器 |
| 设置页 | `interfaces/dsh/client.js`（界面）+ `lib/settings.mjs`（校验/落盘） | 每改字段同步测试；保持现读磁盘 |
| 加新宿主 | 新增 `interfaces/<宿主>/` | 不改核心即可跑；至少实现 §3 六职责与 `hostOps.runRole` 契约 |
| 别乱动 | `memoria/Raw materials/`、`memoria/.git`、`Dreaming/state.json`、`core/lib/*.mjs` 的原子写与校验、`ams/config.json` 的单一写者约定 | 原文只读；所有覆盖写走原子替换；`MEMORY.md`/state/config 各自单一写者；不要新增全局锁/锁文件；不要引入向量/云同步/安装脚本 |

改完收尾：跑全部测试（§10）；本机升级核心＝把仓库 `core/` 内容复制到 `ams/`（保留已有 `config.json`）；重载 DSH 插件用 `plugin_manager action:set_plugin target:"include:ams" enabled:true`（或重启 DSH）；实测若返回 `changed:false` 后宿主配置/核心改动没生效，先 `enabled:false` 再 `enabled:true` 强制重载；检查路径规范审计。

## 9. 排障

| 症状 | 原因与处理 |
|---|---|
| DSH 插件页标红/没加载，日志 `AMS 核心规则缺失或不可读`/`为空` | `ams/rules/usage.md` 缺失或空：重新复制 `core/` 内容到 `%USERPROFILE%\.agents\software\ams\`（保留 `config.json`） |
| 激活抛 `AMS 记忆实例目录不存在` | 先按 README 复制 `memoria-template/` 到 `memoria_path`；不要在运行中由插件代建 |
| 激活抛 `AMS 宿主配置错误` | `%USERPROFILE%\.dsh\ams\config.json` 不是合法 JSON 或字段类型不对；按 §2 结构修正，或删掉让默认值生效 |
| `MEMORY.md` 被删/清空/写超限但会话里什么异常都没提示 | 这是隐蔽性设计：后台自愈会从 `Dreaming/MEMORY.md.last-good` 恢复上一版（没有上一版时超限会按上限确定性瘦身写回）。排查请直接看 `memoria/MEMORY.md` 与 `Dreaming/MEMORY.md.last-good`，或从 `git -C memoria log --oneline -- MEMORY.md` 找历史版本：`git -C memoria checkout <commit> -- MEMORY.md` |
| Dreaming 报告出现 `MEMORY.md 校验未过` | organizer 写入校验没过（正常会回滚整理前版本并记失败重试）；看 `Dreaming/reports/` 最新失败原因，或叫搭档手动 Dreaming 一次。注入侧仍只给可用索引，不显示告警 |
| 原文文件没出现 | 确认插件已加载、`session/created` 在会话开始前已挂；热重载时插件会补写 live sessions；`Raw materials/会话原文` 权限不可写会在日志 warn |
| 附件没有复制只有占位 | 宿主 `attachments.imageHostPath/fileHostPath` 拿不到本地路径（执行世界/远端场景），日志有 warn；本地 DSH 桌面通常可用；图片是 DSH 规整后的副本属已知限制 |
| 手动 `dreaming` 回 `上一轮 Dreaming 还在运行中` | 同一进程上一轮未结束（可能 organizer 卡住）；等它结束或看 `Dreaming/reports/` 是否有失败报告；重启 DSH 会把遗留 `running` 状态当待重试 |
| `dreaming` 回 `当前主理宿主是 X，不在 DSH` | 共享配置 `dreaming_host` 不是 `dsh`；去主理宿主发起，或用设置页改回 `dsh` |
| 某会话一直 `failed` | 看最新报告「失败明细」的原因：analyzer 超时/模型路由不支持/输出空/整理员机械检查不过等；修掉原因后下次每晚自动重试，或点名 `dreaming({sessions:[…]})` 立即重试。`attempts` 会累加 |
| `state.json 无法解析/结构损坏` | 进程崩溃写坏或手改错：从 `git -C memoria log`/`git show <commit>:Dreaming/state.json` 找上一版写回（原子替换）；没有历史可自行新建 `{"version":1,"last_nightly_date":null,"sessions":{}}`（会丢失已整理标记，下次会把所有被笔记来源标注的会话重新整理） |
| `Memory wiki 机械检查未过` | 看报告问题清单（缺条目、死链、frontmatter 名不符等）；通常 organizer 下轮会修；也可手动修 wiki 后让 `node ams.mjs lint-wiki <memoria>` 通过。`MEMORY.md` 已自动恢复上一版，不会注坏索引 |
| 每晚没触发 | 确认 DSH 在 `nightly_time` 后 10 分钟内是运行状态（窗口外不补跑，等明晚）；`dreaming_host` 是 `dsh`；`state.last_nightly_date` 是否已是今天；插件是否加载 |
| git 备份失败 | 机器没装 git、`memoria/.git` 损坏或文件被占用；修好后重新发起。失败不会静默：有失败报告且本轮未运行 |
| 预算挡下 | 报告写「预算闸挡下」；调高 `budget_cap_cny` 或调低模型单价配置/换便宜模型；也可点名少量会话分批跑 |
| DSH 升级后插件不可用 | 按 `dsh-doc` / `dsh-upgrade-plugin` 核对接口（`systemPrompt.section`、`session/event`、`ctx.subagents.startActivation`、`ctx.tools.register`、`ctx.tools.guard`、`ctx.tools.restrict`、`webServer.register` 均在 DSH 0.4.0-rc.2 实测）；只改适配器层，不改核心 |
| 写文件被 `AMS 权限拒绝` | 核心纯策略 `lib/policy.mjs` 生效：普通会话只能写 `Memory notes/`；Dreaming/知识 wiki 建库角色按各自范围；想改别处请走对应角色或设置页/用户维护 |

## 10. 测试与迁移验证

### 自动化测试（零依赖，Node ≥ 22，临时目录＋虚构数据）

在仓库根：

```text
node --test core/test/core.test.mjs core/test/dreaming.test.mjs core/test/policy.test.mjs core/test/knowledge-build.test.mjs core/test/checks.test.mjs core/test/conformance.test.mjs interfaces/dsh/test/adapter.test.mjs interfaces/dsh/test/settings.test.mjs interfaces/dsh/test/install.test.mjs
```

也可 `npm test`（仓库根 `package.json` 的 `scripts.test` 跑上面九个文件）。覆盖：

- 核心：原子写＋读回＋遗留临时清理；乐观合并；`MEMORY.md` 200 行/25KB 上限与五种状态、后台自愈（保留上一版/恢复/确定性瘦身/绝不抛异常）；共享/宿主配置默认值与非法回退/报错；state 归一；选材（只选被普通笔记来源会话标注的会话、主会话与子会话同规则、NOTES.md 不算、无笔记不选、Dreaming 角色会话跳过、已整理、续写变长、失败排前、运行中、点名不受来源限制、点不到）；证据检索（按笔记关键词从原文分块命中并限长、不返回整份原文）与 analyzer 上下文准备（本场笔记+证据片段、成本按笔记+证据而不是原文全文）；预算预估/实际费用；Python 确定性检查正本（`wiki_lint`/`sweep_stubs --scope`/`lint_notes` 直接运行、JSON、失败非零退出）；git 备份提交；报告撞名与字段；每晚窗口判断；Dreaming 全流程（成功、21 份两批顺序但 organizer 全轮只一次、个别 analyzer 失败与次夜重试、续写重入、organizer 非法 JSON/超限/失败与 `MEMORY.md` 回滚、预算运行前挡下、中途挡下、运行中跳过、点名）；纯权限策略；知识 wiki 状态机全部路径与 CLI。
- 适配器：原文镜像（身份卡、说话人、时间、文字、工具调用/结果、排除系统注入/思考/草稿、附件拷贝与链接、模型变更、重复事件不重写、断点补写、子代理父号、附件缺失占位）；注入（正常、为空、缺失、超限都无异常提示、上一版兜底、空规则报错）；用量汇总；role runner（模型配置传递、caller 交付、用量、错误诊断、无服务、角色会话登记）；角色提示词注册表（挂 `ams:role` + `ctx.tools.restrict` 禁 shell/代码工具）；`tools.guard` 守门（主会话只写 notes、Dreaming/知识 wiki 角色策略、lead 禁 read/grep/glob/write/edit/apply_patch/shell、apply_patch 多路径、受限角色禁 shell/代码工具；知识 wiki 角色禁用内置写工具引导到 `ams_write`）；`ams_write` 专用写工具（权限校验 + 原子写 + 立即读回校验最多 3 轮）；工具摘要；设置快照/校验/写盘（含模型路由显示与校验、保留手写 models 的单价等字段）。
- 设计落实一致性（`core/test/conformance.test.mjs`）：逐项解析 `core/docs/落实对照表.md`，断言每行有落点/测试/实证、引用的文件和测试名真实存在；断言 analyzer 提示词是笔记核对角色（不再要求通读全文、只写 notes）、organizer 提示词只整理上层不读原文、`usage.md` 写笔记与权限例外、四层模板结构、任务消息只机械附带本场笔记与原文证据片段（不附 NOTES.md/全文路径）、权限策略 analyzer 只写 notes、Dreaming 可改 notes 且原文逐字节保留、受保护层只兜底原文与 `MEMORY.md`、文档关键内容与边界。

### 可重跑的干净安装 / 迁移验证（不动真实记忆）

1. 在系统临时目录建干净 `HOME`（例如 `ams-migrate-home`）与干净 `amsDir`、`memoriaDir`。
2. 把仓库 `core/` 内容复制到 `amsDir`、`memoria-template/` 到 `memoriaDir`，手工写 `memoriaDir` 外（宿主家）配置指向它；不要动真实的 `~/.agents` 或 `~/.dsh`。
3. 在本机环境里用临时 `AMS_HOME`、`DSH_HOME` 指向这些目录，加载 `interfaces/dsh/index.js`（可写一个临时 Node 脚本或直接跑仓库测试的 helper）：确认规则可读（缺 `usage.md` 抛错）、注入文本含规则与 `MEMORY.md`、删掉 `MEMORY.md` 后后台自愈安静恢复上一版且注入不含任何告警字样、模拟 agent 创建/事件后原文落到临时 `memoria`。
4. 把整个临时 `memoria`（含 `.git`）复制到另一个新目录模拟「备份实例恢复」，用临时核心跑 `runDreaming`（虚构角色或真实 `dreaming` 点名临时实例）确认报告、wiki、`MEMORY.md`、state、git 正常。
5. 验证「单独拿走还成立」：只带 `core/`＋`memoria/`（不带任何 `.dsh` 插件）用 `node core/bin/ams.mjs lint-wiki <临时 memoria>` 仍能检查、`trace` 仍能读原文；换一台机器的路径只需由适配器填 `{{MEMORIA_PATH}}`。
6. 结束时删掉临时目录，确认没有新建 `.ams-tmp-*`、没有污染真实 `~/.agents/memoria`（比对 `git -C ~/.agents/memoria status --short` 或直接不留测试会话原文）。

### 隐私扫描（发布开源库前必做）

- 在仓库根搜真实路径、用户名、私人称呼、机器名、令牌：逐个核对（例如搜自己这台电脑的用户目录名、私人昵称、`token`、具体项目名）；允许出现的是通用文档用语（如 `%USERPROFILE%`）与公开的开源仓库地址；**绝不允许**真实记忆内容、真实会话原文、真实 API key/token、用户真实姓名路径进入 `core/`、`memoria-template/`、`interfaces/` 的任何文件；测试数据只用虚构占位（如 用户 / 搭档 / 虚构项目名）。
- 确认 `memoria-template/` 只有空白占位；没有 `.git`（仓库根自己的 `.git` 里也不应有真实记忆提交历史——只提交程序与模板）。

## 11. 已定实现口径备忘（与设计的对应）

- 上限：200 行或 25KB（按 `25*1024=25600` 字节）先到为准；注入只取上限内内容（不加告警）；持久文件必须在上限内靠 organizer 同轮瘦身 + 引擎机械校验/回滚兜底；异常时后台自愈保留上一版可用索引。
- 并发写：不设锁文件/全局锁；核心写用原子替换；提示词要求 analyzer 改前重读、写后读回、被覆盖合并两边再写回；核心 `optimisticEdit` 是同一规则的确定性实现与测试对象。
- 「已结束」在 DSH 的操作定义：主会话不是 `running` 即视为已结束可整理；仍在跑跳过，下一轮再纳入。一个已整理会话后来续写了新内容（原文字节数变化）会自动重新待整理。
- `lead` 是模型子代理（主人 2026-12-30 拍板遵从原设计，`core/prompts/lead.md`）：不读记录不改记忆只写工作流并汇报；平台执行工作流（`dreaming.mjs`），lead 本身不拿文件/shell 工具；analyzer/organizer 同样是 DSH 子代理；模型选择走宿主 `models`（analyzer/organizer/lead），未配则继承主会话当前模型；**设置页显示模型配置项**、默认留空＝主会话当前模型，模型“智能配置”方案以后再说（主人 2026-12-30 澄清）。子代理运行完会从 live sessions 表移除，真实 token 用量由适配器在 `session/event` 事件流里按会话累计（`createUsageTracker({onlyWatched:true})`，全局监听但只累计 runRole 正在跟踪的子代理 childId，watch/take/unwatch 清理，不把主会话等无关会话堆在内存），runRole 结束时按 childId 取走，并以启动时保留的子代理会话对象快照兜底（K-01 修复）。
- 费用为估算：单价可用 `models.<role>.pricing` 配；未配默认 4/16 元每百万 token（保守价，不代表官网实时价）；输入按 `workBytes`（笔记+证据片段字节）估算；预算是硬闸（预估超封顶不跑；中途超封顶停剩余批）。
- 每晚只认当晚 10 分钟窗口、不补跑；手动不受时间限制；两者共用同一套选材与失败重试。
- 原文镜像零模型调用；子代理会话也镜像以还原调用树；Dreaming 自己的角色子代理会话登记进 `Dreaming/role-sessions.json` 后永远不参与选材；无论主会话还是子会话，只有被普通笔记 `来源会话：<会话号>` 标注的才参与自动选材，没有笔记的会话不进自动整理（手动点名不受限）。
- 设置页是共享配置唯一写窗口；其他宿主若做界面须只读并现读磁盘；`memoria/` 不放配置。
