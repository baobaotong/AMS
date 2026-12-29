# AMS 记忆系统（DSH 适配器）

这个 DSH 插件是通用记忆系统 AMS 的第一具身体——很薄的一层壳，只做 DSH 平台才需要做的事：

1. **会话原文镜像**：每场会话自动落一份原文到 `%USERPROFILE%\.agents\memoria\Raw materials\会话原文\`，包含用户与搭档的完整文字、工具调用与结果、身份卡、时间、用户发进对话的附件链接；不调模型，零额外 token。
2. **注入记忆索引**：每个新会话自动加载 AMS 的使用规则与 `MEMORY.md` 的内容；`MEMORY.md` 缺失、为空或不可读时会在提示词里大声报错，不注入空索引。
3. **Dreaming 发起**：用户说「整理一下记忆」时调用 `dreaming` 工具手动发起；主理宿主为 `dsh` 时，每晚按配置时刻自动整理。lead（确定性编排）→ analyzer（每份会话一个并行）→ organizer（全局整理一次）。
4. **安装与注册**：从 `%USERPROFILE%\.agents\software\ams\` 读核心与规则，从 `%USERPROFILE%\.dsh\ams\config.json` 读记忆目录与模型配置。

## 边界

- 记忆本体是纯文本 Markdown 与 `.agents\memoria\` 里的本地 git 历史，不锁在 DSH 或任何模型里；换宿主只换一层薄适配器。
- 本插件不提供额外检索工具：检索直接用 DSH 自带的 `read` / `grep` / `glob`。
- 完整的功能说明见共享核心 `docs/使用说明.md`，维护与排障见 `docs/agent-guide.md`；DSH 专属安装/开发/测试见本包 `README.md`。
