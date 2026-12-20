# Glink

连接仓库，协同版本。

Glink 是一个本地 Git 工作台，把一起开发的多个仓库和 worktree 组织成一个工作区。

- **桌面与浏览器**：启动应用即可启动服务，支持原生窗口、浏览器访问、托盘驻留和后台启动。
- **工作区**：创建、打开和管理工作区，自动识别递归 submodule，也可以手动连接项目依赖。
- **项目状态**：集中查看各项目的修改与完成状态，设置分支关联和基线。
- **修改与提交**：按项目汇总 staged / unstaged 文件，查看双栏 Diff，逐文件暂存，按依赖顺序提交选定项目。
- **聚焦历史**：查看各项目中 HEAD 包含、基线尚未包含的提交及文件变化。
- **仓库浏览**：浏览提交图、worktree、分支、远端、标签、stash 和 submodule，支持 Commit 与 Amend。
- **冲突处理**：使用三路合并编辑器处理冲突，继续、跳过或中止进行中的 Git 操作。
- **Agent 协作**：启动 Glink 后，通过 MCP 管理工作区、项目依赖与完成状态。

工作区配置保存在本地 YAML 文件中。

## 工作区提交图

每次刷新时，提交图使用基线分支或标签在本地的最新位置。远程跟踪分支以最近一次
fetch 的结果为准，刷新不会主动访问远端。比如将功能分支变基到最新的 `main` 后，
以 `main` 为基线的提交图只显示功能分支独有的提交。

如果基线就是当前检出的分支、引用已删除，或只指定了提交哈希，提交图使用保存的基线提交。
未设置基线时显示 HEAD 的历史。刷新不会改写保存的基线，也不会改变领先计数和修订提交的判断。

修订和追加仍以保存的基线提交为准。选择本地分支或远程跟踪分支作为基线时，只要双方有
共同祖先，且当前 HEAD 尚未包含在保存的基线中，就可以修订自己的提交，无需先合并主线。
使用固定提交或标签作为基线时，HEAD 仍须是基线提交的后代。

## 子模块与共享目录

创建工作区、添加项目和同步时，Glink 会递归登记子模块。只要子模块路径中有一级是
目录符号链接或 Windows junction，就跳过整个子树，包括目标已失效的链接。
独立签出的子模块和 Git linked worktree 仍会被识别，即使它们的 `.git` 是文件。

父仓库仍按 Git 的实际状态显示子模块修改。需要单独管理共享仓库时，可以显式添加它的真实路径。
旧工作区下次同步时会去掉经过链接推断的自动依赖，保留已登记项目和手动依赖。
如果原来登记的目录后来被换成了链接，原项目会显示为不可用。

## 按工作树查询工作区

启动 Glink 后，可通过 MCP 调用 `find_workspaces_by_worktree`，或向本地服务发送相同的 JSON 参数。

```http
POST http://127.0.0.1:4310/api/tools/find_workspaces_by_worktree
Content-Type: application/json

{"worktreePath":"D:/repos/example"}
```

返回所有登记了该工作树根目录的项目。没有匹配时返回 `{"matches":[]}`，有多项时由调用方选择。

```json
{
  "matches": [{
    "workspaceId": "ws-1",
    "workspaceName": "开发",
    "projectId": "project-1",
    "projectName": "example",
    "worktreePath": "D:/repos/example"
  }]
}
```

路径必须是绝对路径。已有目录按真实路径匹配，缺失目录按登记路径匹配。
子目录和同一仓库的其他 worktree 不会匹配到父目录或主工作树。

- `POST /api/tools/get_workspace` 接收 `workspaceId`。它和上述查询都只读已保存的登记信息。
- `POST /api/tools/add_project` 接收 `workspaceId` 和 `worktreePath`。传入可选的 `parentId` 会让父项目手动依赖该项目。
- `POST /api/tools/sync_workspace` 接收 `workspaceId`，会同步子模块并保存变更。`GET /api/workspaces/:id` 也会触发同步。

## 删除工作树

MCP 的 `delete_worktree({ worktreePath: "绝对路径" })` 可删除尚未加入 Glink 的 Git worktree。
有修改、提交丢失风险或受影响的 Glink 项目时，会先请求用户确认；删除 linked worktree 会保留分支。
按工作区项目选择删除仍使用 `delete_workspace_worktrees({ workspaceId, projectIds })`。

## 开发

开发前运行 `git submodule update --init vendor/vscode`，再执行 `pnpm install` 和
`node --run build`。VS Code 子模块为合并编辑器提供源码，版本与 Monaco 保持一致。
