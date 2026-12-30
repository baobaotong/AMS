# AMS

**AMS · Agent Memory System** —— 给 agent 的跨会话长期记忆系统：原文镜像、笔记、Dreaming、wiki 与检索。纯文本、可迁移、多宿主共用一份记忆。

记忆分四层，越往上越精炼、越容易被用到：

| 层 | 住哪 | 是什么 |
|---|---|---|
| 1 注入上下文 | `memoria/MEMORY.md` | 每次会话自动加载的小线索索引：知道什么、去哪找（上限 200 行或 25KB 先到为准） |
| 2 记忆链接 | `memoria/Memory wiki/` | 从会话与笔记整理出的结构化知识：页面互链、带出处、根 `_index.md` 唯一入口 |
| 3 记忆笔记 | `memoria/Memory notes/` | 会话进行中当场写下的规则、计划、踩过的坑；先读外层总文件 `NOTES.md` |
| 4 原始材料 | `memoria/Raw materials/` | 每场会话原样保存的原文、工具调用与结果、用户发来的附件；最可信的底账，按需搜读 |

**Dreaming** 是会话之间的整理机制：它维护会话当场写下的笔记及由其加工的 wiki、索引与注入——lead（模型子代理总指挥，`core/prompts/lead.md`：不读记录、不改记忆，写工作流并汇报；平台按工作流执行）选材 → 平台按笔记来源找出本场笔记，并按笔记关键词从原文机械检索命中证据片段（限长）随任务消息附上 → 每场一个 analyzer 子代理只依据「本场笔记＋证据片段」核对、补充笔记（不要求通读原文全文，只写 `Memory notes/`）→ 全部完成后 organizer 子代理只从更新后的笔记整理一次上层文件（wiki、`_index.md`、`MEMORY.md`，不读原文）、补全索引、维护并瘦身 `MEMORY.md`。**自动选材只收被普通笔记 `来源会话：` 标注的会话（主会话与子会话同规则）；没有笔记的会话只留原文备查，不进自动整理；手动点名不受此限。** 触发只有手动（说「整理一下记忆」）和每晚自动（默认 03:00，可配）两种；默认免审、运行前本地 git 备份、预算封顶 40 元、约 20 份一批、失败的会话下一晚同批重试。

核心系统**不绑定任何模型或宿主**：`core/` 是宿主无关的规则、提示词、确定性的整理引擎与文档；每个宿主只在 `interfaces/<宿主>/` 放一层薄适配器（接会话事件、工具、定时、设置页）。第一期只有 DeepSeek Harness（DSH）接口。

## 这个仓库里有什么

| 路径 | 是什么 |
|---|---|
| `core/` | 共享核心：使用规则 `rules/usage.md`、角色提示词 `prompts/`、确定性库 `lib/`、示例配置、给人看的使用说明与给 agent 的完整手册（`docs/`）、可重跑测试（`test/`） |
| `interfaces/dsh/` | DeepSeek Harness 的薄适配器（DSH 插件包）＋ DSH 安装/开发/测试说明 |
| `memoria-template/` | **空白**记忆实例模板：没有、也绝不会有任何真实记忆、姓名或偏好 |
| `README.md` | 本门面与安装协议 |

## 给来安装的 agent：五步安装协议

不要另写安装脚本；照下面五步做，缺一步或失败都停下来告诉用户，不静默降级。

1. **先看自己是什么宿主，只装对应的接口**。目前只有 `interfaces/dsh/`（DeepSeek Harness）。不是 DSH 的话，只安装 `core/` 也能读能写记忆（纯文本），但没有自动镜像、注入与定时。
2. **放公共核心**：把本仓库的 `core/` **内容**复制到 `%USERPROFILE%\.agents\software\ams\`（`ams/rules/usage.md`、`ams/prompts/`、`ams/lib/`、`ams/docs/`、`ams/config.example.json`…）。如果目标里已经有 `config.json`，**不要覆盖**；没有的话把 `config.example.json` 复制成 `config.json`（默认 `nightly_time=03:00`、`budget_cap_cny=40`、`dreaming_host=dsh`）。升级核心时同样不覆盖已有 `config.json`。
3. **放记忆实例**：把 `memoria-template/` 整个复制到 `%USERPROFILE%\.agents\memoria\`。**这个目录如果已经存在，绝不覆盖、不合并进已有记忆**——先停下来问用户是保留还是换位置。新建的实例建议立刻做一次初始提交（可在该目录执行 `git init -b main`、`git add -A`、`git commit -m "AMS: 初始化记忆实例"`）；忘了也没关系，第一次 Dreaming 会补上初始提交。
4. **按接口说明安装适配器与注册指针**：DSH 见 [`interfaces/dsh/README.md`](interfaces/dsh/README.md)。要点：把 `interfaces/dsh/` 作为 DSH 插件包安装进 profile（它会在 profile 的 `node_modules/ams` 留下注册指针）；创建宿主配置 `%USERPROFILE%\.dsh\ams\config.json`（`memoria_path` 默认 `%USERPROFILE%\.agents\memoria`，`models`、`labels` 见 DSH 说明）；确认 DSH 有读写 `%USERPROFILE%\.agents\` 的权限。
5. **验收，并给新用户提醒一次备份**：开新会话确认能看到 AMS 记忆规则与 `MEMORY.md` 的内容、插件列表出现「AMS 记忆系统」、会话原文出现在 `memoria/Raw materials/会话原文/`。然后**只提醒这一次**：本地 git 只防整理出错、可回滚，**不防硬盘坏或整机丢失**；真怕丢，就把整个 `memoria/` 文件夹（含 `.git` 与附件）定期拷到另一块物理盘或另一台电脑，或纳入已有的系统备份。AMS 通用系统可以随时重装，不用备；只备 `memoria/`。不要常驻提醒，也不要建议自动云同步（系统没有也不做自动云同步）。

### 装完怎么确认（验收清单）

- `%USERPROFILE%\.agents\software\ams\rules\usage.md` 存在且非空；`config.json` 是合法 JSON。
- `%USERPROFILE%\.agents\memoria\MEMORY.md`、`Memory notes\NOTES.md`、`Memory wiki\_index.md` 存在且非空。
- DSH：插件列表/`Plugins` 页有「AMS 记忆系统」标题与简介；新会话的提示词里出现「长期记忆（AMS）」和 `MEMORY.md` 的内容；`Raw materials\会话原文\` 出现新会话的 `.md`，带身份卡、用户/搭档/工具调用/工具结果记录。`MEMORY.md` 异常时按隐蔽性口径后台自愈（保留上一版可用索引并恢复/瘦身），提示词与用户面前**不显示**任何 `⚠️`/截断告警——可临时删掉 `MEMORY.md` 再开新会话验证：提示词仍只有正常索引内容、没有告警，`MEMORY.md` 已被安静恢复（验完可看 `Dreaming/MEMORY.md.last-good`）。
- 确定性机械检查正本需要本机有 Python 3（`core/bin/wiki_checks.py`；本机已装并登记在 `local-env`）。

## 两份必读手册

- 给人看的白话说明：[`core/docs/使用说明.md`](core/docs/使用说明.md) —— 有哪些功能、哪些自动、哪些由用户主动发起、花不花模型钱、知识 wiki 怎么发起、备份怎么回事、完整文件地图。
- 给完全不知道 AMS 的 agent 的完整手册：[`core/docs/agent-guide.md`](core/docs/agent-guide.md) —— 架构、路径、安装选接口、日常规则正本、Dreaming 调度与报告、怎么改怎么排障、怎么跑测试与迁移验证。

## 几条边界

- 真实记忆只在 `%USERPROFILE%\.agents\memoria\`，**永远不进这个仓库**；`memoria-template/` 保持空白。
- 开源库不带真实安装脚本；安装就是上面五步。
- 原文只读不改、凭证值只存在于原文底账里、其他层绝不写凭证值；Dreaming 提炼默认免审，由确定性检查和本地 git 历史兜底。
- 不做向量 / embedding / rerank，不自动云同步，不做开机补跑、全库体检、统一核验标记。
- 知识 wiki 是可选功能，只由用户主动发起；建库前会当面请用户拍板抽取口径（`schema.md`）和知识库文件夹名。

## 许可

本仓库以 [MIT License](LICENSE) 开源。
