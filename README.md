# MCP2bench

在 Codex 里用一句需求搭建一张本机工作台。Codex 查找运行器已接入的 MCP 工具，预览真实数据，保存后给出一个能独立打开的网址。

## 启动并接入 Codex

需要 Node.js 22 或更新版本。在项目目录执行：

```sh
npm ci
npm start
```

打开 `http://127.0.0.1:4321/`。没有保存过工作台时，首页为空。保持运行器在线，在 Codex 中添加名为 `mcp2bench` 的 Streamable HTTP MCP，地址填 `http://127.0.0.1:4321/mcp`。也可以在终端添加，然后重新加载 Codex 配置或开启新对话。

```sh
codex mcp add mcp2bench --url http://127.0.0.1:4321/mcp
```

## 授权 GitHub MCP

在 GitHub 创建个人访问令牌，确保能读取源仓库的 Actions，并能在目标仓库创建 Issue。细粒度令牌需要源仓库的 Actions 读权限和目标仓库的 Issues 写权限。将令牌放入启动运行器的终端环境变量 `GITHUB_MCP_TOKEN`。[GitHub 令牌设置](https://github.com/settings/personal-access-tokens)

在项目目录创建 `sources.local.json`，保留环境变量占位符，然后重启运行器。

```json
{
  "github": {
    "url": "https://api.githubcopilot.com/mcp/",
    "headers": {
      "Authorization": "Bearer ${GITHUB_MCP_TOKEN}",
      "X-MCP-Toolsets": "actions,issues"
    },
    "write": ["issue_write"]
  }
}
```

在 Codex 中用 `list_source_tools` 检查 `actions_list` 和 `issue_write` 是否可用。连接缺凭据时会显示变量名，GitHub 拒绝连接时可以据此检查令牌和仓库授权。连接配置支持其他 Streamable HTTP MCP，可省略 `headers`。工具未声明只读时，可在连接的 `read` 数组中明确列出已确认只读的工具名。[GitHub MCP 配置](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md)

## 搭建发布排查台

在 Codex 发一句需求，把 `YOUR-OWNER/YOUR-REPO` 换成可以写入的目标仓库。也可以替换源仓库、构建范围和筛选条件。

> 用 MCP2bench 搭一张发布排查台，汇总 `openai/codex` 和 `microsoft/vscode` 各自最近 20 条失败构建，展示仓库、分支和原构建链接，按仓库或分支筛选。每行可以在 `YOUR-OWNER/YOUR-REPO` 创建排查单，正文带该行的原构建链接。先预览，再保存并给我地址。

Codex 用 `list_source_tools` 发现工具，用 `preview_source_tool` 查看真实结果，再调用 `preview_workbench_draft` 和 `save_workbench`。如 Codex 提示确认，允许保存这张工作台。保存会再次验证查询和当前记录的操作参数，返回独立网页地址。用 `list_workbenches` 可以找回地址。

<details>
<summary>查看可用于预览和保存的示例定义</summary>

```json
{
  "workbench": {
    "id": "release-triage",
    "title": "发布排查台",
    "queries": [
      {
        "source": "github",
        "tool": "actions_list",
        "args": {
          "method": "list_workflow_runs",
          "owner": "openai",
          "repo": "codex",
          "perPage": 20,
          "workflow_runs_filter": { "status": "failure" }
        },
        "resultPath": "/workflow_runs",
        "rowFields": { "repository": "openai/codex" }
      },
      {
        "source": "github",
        "tool": "actions_list",
        "args": {
          "method": "list_workflow_runs",
          "owner": "microsoft",
          "repo": "vscode",
          "perPage": 20,
          "workflow_runs_filter": { "status": "failure" }
        },
        "resultPath": "/workflow_runs",
        "rowFields": { "repository": "microsoft/vscode" }
      }
    ],
    "rowKey": "/html_url",
    "columns": [
      { "label": "仓库", "path": "/repository" },
      { "label": "分支", "path": "/head_branch" },
      { "label": "原构建", "path": "/html_url", "type": "link" }
    ],
    "filters": [
      { "id": "repository", "label": "仓库", "path": "/repository" },
      { "id": "branch", "label": "分支", "path": "/head_branch" }
    ],
    "actions": [
      {
        "id": "create-issue",
        "label": "创建排查单",
        "source": "github",
        "tool": "issue_write",
        "args": {
          "method": "create",
          "owner": "YOUR-OWNER",
          "repo": "YOUR-REPO",
          "title": "跟进失败构建"
        },
        "rowArgs": { "body": "/html_url" },
        "resultUrlPath": "/url"
      }
    ]
  }
}
```

`queries` 按声明顺序合并记录，单次查询也可以用 `query`。每个查询的 `rowFields` 补上返回中缺少的仓库名。GitHub MCP 实测可在 `workflow_runs_filter.status` 传 `failure` 查询失败构建。如果改查 `completed`，可用 `where: { "path": "/conclusion", "equals": "failure" }` 筛出该范围内的失败记录。路径采用 JSON Pointer，例如用 `/workflow_runs` 选结果数组，用 `/html_url` 取记录里的链接。结果本身是数组时可省略 `resultPath`。

筛选选项来自当前记录的文本字段。动作的 `args` 是固定参数，`rowArgs` 从点击的记录取值。用整个表内唯一且稳定的字段作 `rowKey`，例如原构建链接。

</details>

## 两轮使用

1. 保存后结束 Codex 对话，保持运行器在线。用普通浏览器打开工作台，任选仓库或分支后点击「筛选」。打开一条原构建链接核对，再点同一行的「创建排查单」。从结果页进入 GitHub，核对目标仓库和 Issue 正文里的原构建链接。如果结果不确定，先在目标仓库核对。
2. 用相同的数据目录、配置和端口重启运行器。等源仓库有新的失败构建后，从同一地址打开工作台，筛选并选择另一条记录，再创建排查单并在 GitHub 核对第二个 Issue。使用自己能运行构建的测试仓库，可以按自己的节奏验证新数据。

工作台定义默认保存在 `.workbench/`。可用 `WORKBENCH_DATA_DIR` 更换数据目录、`WORKBENCH_PORT` 更换端口、`WORKBENCH_SOURCES` 指定连接配置。每次打开页面都会重新向外部 MCP 取数。

`npm test` 通过公开 MCP 接口和独立网页入口验证预览、保存、筛选、操作和重启流程。

## 另一个只读示例

同一运行器也可以接入公开 MCP，用另一项需求搭建新的工作台。[搭建 OpenAI 文档查阅台](docs/openai-docs-workbench.md)
