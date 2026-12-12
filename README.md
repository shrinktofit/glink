# Glink

连接仓库，协同版本。

Glink 是一个本地 Git 工作台，把一起开发的多个仓库和 worktree 组织成一个工作区。

- **桌面与浏览器**：启动应用即可启动服务，支持原生窗口、浏览器访问、托盘驻留和后台启动。
- **工作区**：创建、打开和管理工作区，自动识别递归 submodule，也可以手动连接项目依赖。
- **项目状态**：集中查看各项目的修改与完成状态，设置分支关联和基线。
- **修改与提交**：按项目汇总 staged / unstaged 文件，查看双栏 Diff，逐文件暂存，按依赖顺序提交选定项目。
- **聚焦历史**：查看各项目从基线到 HEAD 的提交及文件变化。
- **仓库浏览**：浏览提交图、worktree、分支、远端、标签、stash 和 submodule，支持 Commit 与 Amend。
- **冲突处理**：使用三路合并编辑器处理冲突，继续、跳过或中止进行中的 Git 操作。
- **Agent 协作**：启动 Glink 后，通过 MCP 管理工作区、项目依赖与完成状态。

工作区配置保存在本地 YAML 文件中。

MCP 的 `delete_worktree({ worktreePath: "绝对路径" })` 可删除尚未加入 Glink 的 Git worktree。
有修改、提交丢失风险或受影响的 Glink 项目时，会先请求用户确认；删除 linked worktree 会保留分支。
按工作区项目选择删除仍使用 `delete_workspace_worktrees({ workspaceId, projectIds })`。

开发前运行 `git submodule update --init vendor/vscode`，再执行 `pnpm install` 和
`node --run build`。VS Code 子模块为合并编辑器提供源码，版本与 Monaco 保持一致。
