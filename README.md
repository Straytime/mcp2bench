# MCP2bench

在 Codex 里用一句需求搭建一张本机工作台。Codex 查找运行器已接入的 MCP 工具，预览真实数据，保存后给出一个能独立打开的网址。

## 启动

需要 Node.js 22 或更新版本。在本项目目录运行：

```sh
npm ci
npm start
```

首页是 `http://127.0.0.1:4321/`，首次启动时为空。保持运行器在线，在 Codex 里添加名为 `mcp2bench` 的 Streamable HTTP MCP，地址填写 `http://127.0.0.1:4321/mcp`。也可以用 Codex CLI 添加，随后按 Codex 提示重新加载配置或开启新对话。

```sh
codex mcp add mcp2bench --url http://127.0.0.1:4321/mcp
```

## 接入 GitHub MCP

在 [GitHub 的令牌设置](https://github.com/settings/personal-access-tokens) 创建能读取目标仓库 Actions 的个人访问令牌。将令牌放入启动运行器的终端环境变量 `GITHUB_MCP_TOKEN`，并在项目目录创建 `sources.local.json`。

```json
{
  "github": {
    "url": "https://api.githubcopilot.com/mcp/",
    "headers": {
      "Authorization": "Bearer ${GITHUB_MCP_TOKEN}",
      "X-MCP-Toolsets": "actions"
    }
  }
}
```

把环境变量占位符原样留在文件中。连接配置只在启动时加载，改完后重启运行器。在 Codex 调用 `list_source_tools` 检查 GitHub MCP。缺少变量时会显示变量名，GitHub 拒绝连接时会提示检查令牌和仓库授权。远程连接用 Streamable HTTP，`headers` 可省略。源可以用 `read` 数组补充明确允许试读的工具名，适用于工具没有声明 `readOnlyHint` 的情况。

## 搭建失败构建工作台

在 Codex 里发一句需求，例如「用 MCP2bench 搭一张工作台，查看 `openai/codex` 最近 100 次已完成构建里的失败记录，显示仓库、分支和原构建链接。」

1. 用 `list_source_tools` 找到可读的 GitHub 工具。用 `preview_source_tool` 查看实际参数和返回。
2. 用 `preview_workbench_draft` 查看实时数据在表里的样子。
3. 用 `save_workbench` 保存。返回的地址可以在普通浏览器打开，运行器会每次重新取数。用 `list_workbenches` 找回已保存的地址。

真实 GitHub MCP 的一份草稿参数如下。查询从最近 100 次已完成的构建中筛出失败记录，`rowFields` 补上返回里省略的仓库名。如果所用 MCP 的返回结构不同，按试读结果调整路径。

```json
{
  "workbench": {
    "id": "codex-failed-builds",
    "title": "Codex 失败构建",
    "query": {
      "source": "github",
      "tool": "actions_list",
      "args": {
        "method": "list_workflow_runs",
        "owner": "openai",
        "repo": "codex",
        "perPage": 100,
        "workflow_runs_filter": { "status": "completed" }
      },
      "resultPath": "/workflow_runs",
      "rowFields": { "repository": "openai/codex" },
      "where": { "path": "/conclusion", "equals": "failure" }
    },
    "rowKey": "/id",
    "columns": [
      { "label": "仓库", "path": "/repository" },
      { "label": "分支", "path": "/head_branch" },
      { "label": "原构建", "path": "/html_url", "type": "link" }
    ]
  }
}
```

路径采用 JSON Pointer。例如 `/workflow_runs` 选择结果里的数组，列的 `path` 从单条记录取值。结果本身就是数组时可省略 `resultPath`。每次保存都会先用真实只读查询验证工作台。

## 数据位置

定义默认保存在 `.workbench/`，可用 `WORKBENCH_DATA_DIR` 指定别的位置。端口用 `WORKBENCH_PORT` 指定，连接配置文件用 `WORKBENCH_SOURCES` 指定。使用同一数据目录和端口重启，工作台地址保持可用。

`npm test` 通过 MCP 和独立网页入口运行集成测试。
