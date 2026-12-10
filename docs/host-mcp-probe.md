# 宿主 MCP 代调实测

2026-12-09 · [探针 #21](https://github.com/Straytime/mcp2bench/issues/21) · [规格 #20](https://github.com/Straytime/mcp2bench/issues/20)

## GitHub Copilot

本机使用 `@microsoft/copilot-sdk@2.0.10`、Copilot runtime 1.0.123、协议版本 4。在临时会话中启用 Copilot 自带的 GitHub MCP，宿主显示来源为 `builtin`，认证方式为 `gh-cli`。GitHub CLI 的已遮盖登录状态证实当前授权为 OAuth App。探针使用该登录态，未再次授权。[GitHub 凭据类型](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github#githubs-token-formats)

| 操作 | 脱敏回执 |
| --- | --- |
| 用 `session.rpc.mcp.listTools` 查看 `github-mcp-server` | `issue_read` 标为只读，必填参数为 `method`、`owner`、`repo`、`issue_number` |
| 用同一会话的 `session.rpc.mcp.callTool` 调用 `issue_read`，`method: "get"` | 返回结构化 Issue #2；链接和创建时间均与独立查询的记录一致；GitHub 仓库可见性为 `PRIVATE` |
| 本地无副作用的非只读工具，宿主确认选择拒绝 | 宿主触发 MCP 权限回调，直接调用返回 `permission_denied` |
| 同一测试工具，宿主确认选择仅允许本次 | 宿主触发 MCP 权限回调，成功回执保留 `structuredContent` 和 `isError: false` |
| 本地工具返回明确的 MCP 错误 | 直接调用保留 `isError: true` |

探针在 Copilot 的同一在线会话中列出和调用外部工具。写入确认由 Copilot runtime 发起，宿主界面呈现并回传用户选择。探针使用本地测试工具验证审批，并从 GitHub 读取私有记录。[Copilot SDK 会话 MCP 接口](https://github.com/github/copilot-sdk/blob/31cbab508382e821b782b10c3d20f5442ea8da00/nodejs/src/generated/rpc.ts#L75887-L75918)

### 复现私有读取

1. 确认 GitHub CLI 当前已有 OAuth 登录。用 GitHub 核对测试仓库可见性为私有，取一条记录的编号和创建时间作为基准。若检查 `gh auth status`，使用默认的遮盖输出。
2. 在仓库根目录运行以下命令，把仓库、编号和创建时间换成第 1 步的测试记录。探针在临时目录安装固定版本 SDK，使用单独的 Copilot 会话，只输出连接类型、参数名和比对结果。

```sh
probe_dir=$(mktemp -d)
repository='OWNER/REPO'
issue=2
created_at='YYYY-MM-DDTHH:MM:SSZ'
cp docs/probe-copilot-mcp.mjs "$probe_dir/"
npm install --prefix "$probe_dir" @microsoft/copilot-sdk@2.0.10
node "$probe_dir/probe-copilot-mcp.mjs" "$repository" "$issue" "$created_at"
```

### 同一会话搭台与真实写回

2026-12-09 在 macOS 使用 Copilot CLI 1.0.123、SDK 2.0.10、内置 `github-mcp-server` 和既有 GitHub CLI OAuth 登录验收。Copilot 扩展接入前台会话，运行器使用空的来源文件 `{}` 和 `WORKBENCH_COPILOT_WRITE=add_issue_comment`，GitHub 服务地址和凭据由宿主管理。工作台和行操作保存了同一个会话、服务器及账号引用。 [读取 #22](https://github.com/Straytime/mcp2bench/issues/22) · [写回 #23](https://github.com/Straytime/mcp2bench/issues/23)

| 操作 | 脱敏结果 |
| --- | --- |
| Agent 发现来源、预览源数据和草稿、保存、打开 | Copilot 工具回执及 Chrome 独立网页显示私有测试仓库的 #2 和 #1。GitHub 核对两条记录的留言数均为 0 |
| 在 Chrome 点击 #2 的留言按钮，在 Copilot 按 Esc 拒绝 | 审批框显示了已核对的仓库、`issue_number: 2` 和唯一测试留言正文。页面提示拒绝并指向原会话，两条记录的留言数仍为 0 |
| 再次点击 #2，在 Copilot 选择仅本次允许 | 页面显示成功，并使用工具回执的 `/html_url` 提供结果链接。独立 GitHub 查询验证链接和正文完全一致，#2 新增一条留言，#1 的状态、留言数和更新时间均无变化 |
| 发送后回执丢失 | 自动化测试模拟源系统已写入后断开，页面提示到源系统核对，仅发送了一次 |

复现时按 README 的 Copilot CLI 步骤同时开放 `list_issues` 和 `add_issue_comment`，保持手动审批。在获准的私有测试仓库准备两条 Issue，先用 GitHub CLI 记录两条记录的留言数和更新时间。让 Agent 用 `list_issues` 搭台，把行的 `/number` 传给 `issue_number`，把 `/html_url` 设为结果链接。保存后在独立网页选择一行，在 Copilot 核对参数后审批，再用 GitHub CLI 核对两条记录。Copilot CLI 验收覆盖工具回执，网页交互在独立 Chrome 验证。 [启动方式](../README.zh-CN.md#github-copilot-cli)

## Cursor

2026-12-09 的探针检查了 Cursor 3.30.14（构建 `5f54c81`）、Grok CLI 1.0.34 和当时 TypeScript SDK 的 `settingSources`。公开入口能注册 MCP，或启动独立 Agent 通过模型回合调用工具。仅配置在 Cursor 桌面工作区的连接仍需由运行器单独接入。[扩展 API](https://docs.grok.com/build/agents-window/extension-api) · [TypeScript SDK](https://docs.grok.com/build/agents-window/sdk/typescript#what-gets-loaded)

2026-12-10 通过 Cursor 官方页面确认账号后，运行器按 Dashboard 名称发现该账号已连接的 Notion 工具，无需再次进行 Notion 授权。工作台完成预览和保存，在独立 Chrome 页面通过已允许的行操作创建了一条私有子页面，写入无需模型回合。另一路 Notion 直连 OAuth 授权成功，独立读取核对了新页面和父页面。[接入步骤](../README.zh-CN.md#cursor)

## Codex

Codex CLI 0.155.1 的 App Server 支持按线程列工具并直接调用。测试从 `initialize`、`initialized` 和 `thread/start` 开始，随后用同一线程 ID 调 `mcpServerStatus/list` 和 `mcpServer/tool/call`。本机桌面内置连接 `codex_apps` 的认证状态为 `bearerToken`。[App Server](https://learn.chatgpt.com/docs/app-server)

用线程策略 `untrusted` 和用户审批执行本机无副作用的测试工具，宿主工具审批配置为 `prompt`，测试工具标注 `readOnlyHint: false` 和 `destructiveHint: true`。直连接口收到 `isError: false` 的执行回执，宿主发出零条审批请求。这个接口没有沿用 Codex Agent 回合的 MCP 工具审批。[直连接口](https://github.com/openai/codex/blob/rust-v0.155.1/codex-rs/app-server/src/request_processors/mcp_processor.rs#L532-L547) · [Agent 回合审批](https://github.com/openai/codex/blob/rust-v0.155.1/codex-rs/core/src/mcp_tool_call.rs#L219-L289)

## Visual Studio Code

检查了本机 VS Code 1.147.0 的公开扩展 API。它可以从扩展通过 `vscode.lm.tools` 读出参数，通过 `vscode.lm.invokeTool` 触发宿主确认。工具描述缺少稳定的 MCP 来源标识，MCP 的 `isError` 也未包含在公开的调用回执中。该候选停在接口检查。[公开 API](https://code.visualstudio.com/api/references/vscode-api#lm) · [来源标识](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/api/common/extHostLanguageModelTools.ts#L44-L70) · [回执转换](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/contrib/mcp/common/mcpLanguageModelToolContribution.ts#L268-L280)
