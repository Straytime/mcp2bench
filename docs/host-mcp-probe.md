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

后续可用 Copilot 的同一在线会话列出和调用外部工具。写入确认由 Copilot runtime 发起，宿主界面呈现并回传用户选择。此次确认使用本地测试工具，GitHub 只执行了读取。现有前台 Copilot 对话接入和真实写回留待后续验收。[Copilot SDK 会话 MCP 接口](https://github.com/github/copilot-sdk/blob/31cbab508382e821b782b10c3d20f5442ea8da00/nodejs/src/generated/rpc.ts#L75887-L75918)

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

## Cursor

本机 Cursor 3.30.14（构建 `5f54c81`）的扩展 API 提供 MCP 注册和注销。同机 Grok CLI 1.0.34 的 `grok mcp --help` 提供连接配置和诊断命令。TypeScript SDK 的 `settingSources` 可以加载本机 OAuth，但会启动独立 Agent，公开方法通过模型回合使用工具。没有找到能让运行器直接列出和调用当前 Cursor 工作区已授权工具的公开接口。[扩展 API](https://docs.grok.com/build/agents-window/extension-api) · [TypeScript SDK](https://docs.grok.com/build/agents-window/sdk/typescript#what-gets-loaded)

## Codex

Codex CLI 0.155.1 的 App Server 支持按线程列工具并直接调用。测试从 `initialize`、`initialized` 和 `thread/start` 开始，随后用同一线程 ID 调 `mcpServerStatus/list` 和 `mcpServer/tool/call`。本机桌面内置连接 `codex_apps` 的认证状态为 `bearerToken`。[App Server](https://learn.chatgpt.com/docs/app-server)

用线程策略 `untrusted` 和用户审批执行本机无副作用的测试工具，宿主工具审批配置为 `prompt`，测试工具标注 `readOnlyHint: false` 和 `destructiveHint: true`。直连接口收到 `isError: false` 的执行回执，宿主发出零条审批请求。这个接口没有沿用 Codex Agent 回合的 MCP 工具审批。[直连接口](https://github.com/openai/codex/blob/rust-v0.155.1/codex-rs/app-server/src/request_processors/mcp_processor.rs#L532-L547) · [Agent 回合审批](https://github.com/openai/codex/blob/rust-v0.155.1/codex-rs/core/src/mcp_tool_call.rs#L219-L289)

## Visual Studio Code

检查了本机 VS Code 1.147.0 的公开扩展 API。它可以从扩展通过 `vscode.lm.tools` 读出参数，通过 `vscode.lm.invokeTool` 触发宿主确认。工具描述缺少稳定的 MCP 来源标识，MCP 的 `isError` 也未包含在公开的调用回执中。该候选停在接口检查。[公开 API](https://code.visualstudio.com/api/references/vscode-api#lm) · [来源标识](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/api/common/extHostLanguageModelTools.ts#L44-L70) · [回执转换](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/contrib/mcp/common/mcpLanguageModelToolContribution.ts#L268-L280)
