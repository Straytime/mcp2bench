# MCP2bench

[English](README.md)

MCP2bench 把 MCP 工具组织成可在浏览器里反复打开和操作的本机工作台。在 Agent 中交代需求，预览真实数据，再保存为独立地址。运行器在线时可从网页继续使用工作台。使用 GitHub Copilot 连接的工作台还需要原 Copilot 会话在线。

## 启动并接入宿主

需要 Node.js 22.13 或更新版本。在项目目录安装依赖并启动运行器。

```sh
npm ci
npm start
```

[打开本机首页](http://127.0.0.1:4321/)，点击标题重开已保存的工作台。列表为空时，告诉宿主 Agent 你想查看哪些数据、执行哪些操作。接入后可以先[试用只读查阅台](#试用只读查阅台)。

Agent 通过 Streamable HTTP 接入 `http://127.0.0.1:4321/mcp`。运行器可以通过 Cursor 账号、直连或在线的 Copilot 会话调用外部 MCP。

### Cursor

打开用来发起 Agent 对话的本地项目，把 `mcp2bench` 条目加入项目 `.cursor/mcp.json` 的 `mcpServers`，然后在 **Customize → MCPs** 启用该项目服务器。

```json
{
  "mcpServers": {
    "mcp2bench": { "url": "http://127.0.0.1:4321/mcp" }
  }
}
```

1. 先在 Cursor Dashboard 的 MCP 设置中连接服务，再请 Agent 按 Dashboard 中的准确名称使用该连接器。Agent 调用 `request_source_connection`，把名称传给 `cursorConnector`。宿主显示的名称与 Dashboard 一致时，可以直接使用。[Cursor Dashboard](https://cursor.com/dashboard)
2. 如果运行器需要确认账号，打开 Agent 给你的本机连接页，点击「连接 Cursor 账号」。打开 Cursor 官方页面并确认账号，再回到本机连接页核对连接器和账号。
3. 查看「已允许的只读工具」。未标明读写类型的工具，确认不会修改数据后才能勾选「允许查询」。「允许写入」只选工作台动作需要的工具。同一工具只能选一种权限。改动后点击「保存权限」，回到原搭台对话，请 Agent 继续。

工作台沿用已确认的 Cursor 连接器和账号。运行器保持在线即可使用，搭台对话可以关闭。如果服务只配置在桌面端，或 Dashboard 连接器不可用，在同一个来源连接页按下面的步骤直连 MCP。

### Codex

注册运行器后重新加载 MCP 配置，或开启新对话。

```sh
codex mcp add mcp2bench --url http://127.0.0.1:4321/mcp
```

要从网页发问，请保持原 Codex 对话打开。用同一本机账号和 Codex 环境启动运行器，确保运行器的 `PATH` 能找到 `codex`。可用 `codex queue --help` 检查是否支持 `--thread` 和 `--message`。无需另启 Agent。

Agent 用 `list_source_tools` 找到运行器能调用的工具，用 `preview_source_tool` 查看真实返回，再调用 `preview_workbench_draft` 和 `save_workbench`。宿主提示确认时，允许这次保存。保存后的地址可以直接在浏览器打开，也可以用 `list_workbenches` 找回。

无论是固定查询、按需调用还是行操作，都使用 `list_source_tools` 返回的 `source`。通过本机连接页接入的服务使用保存的来源引用。在 `sources.local.json` 中配置的 HTTP MCP 使用配置中的名称，例如 `"openai-docs"`。Copilot 使用由 `adapter` 和 `id` 组成的不透明引用，绑定选定的连接和账号。

### 直连远程 MCP

把服务的 Streamable HTTP MCP 地址告诉 Agent，打开 `request_source_connection` 返回的本机连接页。如果是从 Cursor 改用直连，在原来源的连接页填写或修正 MCP 地址，再授权。

点击「使用服务方 OAuth 授权」，在服务方页面选择账号和工作区。如果服务使用 Bearer 令牌或 API Key，在本机表单提交。在连接页核对来源和连接方式，按上文确认并保存查询或写入权限，再回到原搭台对话，让 Agent 沿用同一个来源继续。

已保存的工作台提示需要重连时，点击「重新连接来源」。遇到 HTTP 401 请检查凭据，遇到 HTTP 403 请确认账号有访问权限。新凭据验证失败时保留原连接，更换成功后再核对工具权限。

### GitHub Copilot CLI

通过已登录的 Copilot CLI 会话使用其内置 GitHub MCP。已在 macOS 上用 Copilot CLI 1.0.123 验证。在 MCP2bench 项目目录保持 `npm start` 运行，再从同一目录打开另一个终端。

```sh
copilot --experimental --add-github-mcp-tool=list_issues \
  --additional-mcp-config='{"mcpServers":{"mcp2bench":{"type":"http","url":"http://127.0.0.1:4321/mcp","tools":["*"]}}}'
```

在 Copilot 中允许启动项目的 `mcp2bench` 扩展。请 Copilot 使用内置 GitHub MCP，为你有权访问的仓库搭一张只读 Issue 工作台。GitHub 授权留在 Copilot。

请 Copilot 调用 `open_workbench`，也可以在浏览器打开保存后的地址。多个 Copilot 会话可以共用一个数据目录，每个工作台从保存时绑定的会话读取实时数据，请保持对应会话在线。如果工作台提示来源不可用，在项目目录用原启动命令加上 `--resume=SESSION_ID`，然后在 Copilot 检查 GitHub MCP 连接。要换会话或账号，用新来源重新预览和保存。手动设置 `WORKBENCH_DATA_DIR` 时，请为运行器和 Copilot 设置同一个目录。 [Copilot CLI 配置与权限](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)

升级运行器后，恢复原 Copilot 会话以加载新版扩展。旧 Copilot 工作台仍可从原地址打开，沿用原连接。要更新已保存的定义，用 `list_source_tools` 返回的原连接引用填写查询和动作，再用原工作台 ID 预览和保存。旧直连 HTTP 工作台继续使用配置中的连接名。

如果要让工作台的行按钮给 GitHub Issue 留言，用 `WORKBENCH_COPILOT_WRITE=add_issue_comment npm start` 启动运行器，并在上面的 Copilot 命令中加入 `--add-github-mcp-tool=add_issue_comment`。保持 Copilot 的手动审批模式。在独立网页点击某行按钮后，可在 Copilot 核对所选记录和参数，再决定是否批准。预览、保存和打开只读取实时数据。未收到回执时，先到 GitHub 核对再决定是否重试。 [宿主 MCP 实测](docs/host-mcp-probe.md)

## 试用只读查阅台

在运行器项目目录的 `sources.local.json` 中加入公开的 OpenAI 文档 MCP，保留已有条目。连接配置变更后重启运行器。

```json
{
  "openai-docs": { "url": "https://developers.openai.com/mcp" }
}
```

给 Agent 一条使用公开文档源的搭台需求。

> 用 MCP2bench 搭一张查阅台，显示与 MCP Streamable HTTP 相关的三条 OpenAI 文档，列出文档标题和原文链接。先预览，再保存并给我地址。

这个公开连接无需令牌。工具名是 `search_openai_docs`，结果数组在 `/hits`，标题和链接分别取 `/hierarchy/lvl1` 和 `/url`。[详细查阅台示例](docs/openai-docs-workbench.md)

想在同一张工作台反复换词搜索，可以用同一个连接给 Agent 这条需求。

> 用 MCP2bench 搭一张 OpenAI 文档查阅台，让我输入关键词搜索，在原页点开章节，选一段原文交给 Agent。请用 `get_workbench_design` 的 `searchPreset`，先预览再保存，给我网页地址。

搜索 `MCP Streamable HTTP`，点开章节，选中一段正文后点击「摘录选中文字」。在自动展开的草稿里核对摘录、标题、链接和提交时的搜索词，可补充问题，再[发送或复制](#向-agent-提问)。换搜 `Structured Outputs` 无需重新搭台。重开原地址时，搜索框恢复为空。

## 用预置组件搭台

运行器统一提供首页、来源授权、标题栏、协作入口和写入确认。你和宿主 Agent 决定内容区的布局、信息密度、图表和工作台动作，包括何时可以执行、如何解读和展示结果。

预置组件、自定义组件和自定义视图默认使用「青瓷」样式，旧工作台重开即可沿用。让 Agent 调用 `get_workbench_design`，将 `section` 设为 `design` 查看[设计指南](DESIGN.md#design-the-task-area)，设为 `css` 查看默认样式。任务有特殊需要或用户明确要求时，只在对应组件或视图的 `css` 中调整，保留公共界面。

简单表格可直接用 `columns`、`filters` 和行操作。需要交互时，让 Agent 用下表中的 `section` 调用 `get_workbench_design`。取出返回的同名配置，按 `list_source_tools` 的结果核对每个 `source`，再作为 `workbench` 传给 `preview_workbench_draft` 和 `save_workbench`。

| `section` | 工作台 ID | 可以做什么 |
| --- | --- | --- |
| `searchPreset` | `openai-docs` | 搜索文档、打开章节并摘录原文。 |
| `buildPreset` | `github-builds` | [选择失败构建并创建排查单](#搭建-github-发布排查台)。 |
| `trendPreset` | `github-builds` | 统计当前查询样本中的失败构建，按 UTC 日期展示七天趋势，点柱形筛选。 |
| `issuePreset` | `github-issue-form` | [预览新 Issue 并按需追加评论](#从空白表单创建-github-issue-并追加评论)。 |
| `markdownPreset` | `github-issue-form` | 本地实时预览 Markdown，提交时保留原文。 |

在 `preset` 中把列表、表格与详情、正文、状态组合起来。控件可以横排、纵排，也可以放入网格、分栏、标签页或表单。固定查询用 `query` 或 `queries`，并提供唯一的 `rowKey`。搜索、选择和按钮按需触发的工具用 `calls` 声明。空白表单可以没有初始记录。预览和保存只执行固定查询。

例如要把文档查阅台改成上下排列，用 `get_workbench` 读回定义，只把 `preset.children[1].type` 从 `split` 改成 `stack`。保留子组件、调用和 ID，预览、保存后用 `open_workbench` 重开原地址。输入、选择和调用结果仅在当前页面保留。

### 给已有布局添加自定义组件

两份 GitHub 改造范例沿用原工作台 ID。按下文保存两套原版示例后，可在 Cursor 本地工作区给 Agent 这条需求。

> 用 `get_workbench` 读取 `github-builds` 和 `github-issue-form`。分别取 `get_workbench_design` 的 `trendPreset` 和 `markdownPreset`，在构建列表上方加趋势图，建单表单只替换正文预览。保留原 ID、查询、筛选、输入、调用和回执链接。分别预览、保存并重开原地址。GitHub 写入由我在网页确认。

在 `preset` 的分栏、网格、标签页等布局中加入 `type: "custom"` 的组件，提供 `html`、`js` 和可选的 `css`。组件脚本在隔离环境中运行，沿用工作台样式，通过 `bench.subscribe` 获取记录、输入和结果。它可以选择记录、筛选列表、修改输入，也能用 `bench.call(id)` 触发已声明的调用。每次写入仍需单独确认。[组件接口](DESIGN.md#custom-components-inside-a-preset)

## 添加自定义视图

顶层 `custom` 可单独搭台或与 `columns` 搭配，两种用法都省略 `preset`。调用 `get_workbench_design` 时省略 `section` 可取得完整指南，包括图表示例 `example`、交互查询示例 `searchExample`、行操作示例 `actionExample` 和独立表单示例 `callExample`。

新脚本用 `calls` 声明工具，通过 `await bench.call(id, inputs)` 调用。独立表单只需 `id`、`title`、`custom` 和 `calls`。每项调用指定唯一的 `id`、来源 `source`、工具 `tool` 和用途 `access`（`"read"` 或 `"write"`）。固定参数放在 `args`，动态参数名列在 `inputArgs`。从草稿、所选记录、本地计算或上一步结果中取值，按声明的参数名传入，保留 JSON 类型。预览和保存时会校验声明，跳过脚本执行。

用户操作后，脚本可以直接读取数据，也可以请求写入。每次写入都要在工作台外层单独确认。脚本在原页拿到结构化结果、解析后的 JSON 或普通文本，自行决定下一步。要同时保留所有内容块和结构化结果，用 `bench.call(id, inputs, { raw: true })`。在此模式下，如果工具返回 `isError: true`，调用会抛出错误，`error.code` 为 `failed`。重试前先查看 `error.result`，确认哪些操作已经完成。

已有的 `reads` 和 `bench.read` 仍支持给只读工具传文本参数。自定义视图示例 `searchExample` 用 `bench.quote(text, { title, url, query })` 将摘录放入提问草稿。

1. 使用 `query` 或 `queries` 时，设置稳定的 `rowKey`。保留 `columns` 就能在表格旁添加 `custom`，省略 `columns` 即可自定义整页主内容。用 `bench.subscribe` 展示筛选后的记录，用 `bench.select(key)` 选中记录。
2. 配置行操作时，从 `list_source_tools` 选择已授权的动作工具。固定参数放在 `args`，当前行的字段用 `rowArgs` 映射。按备注示例声明 `inputArgs: ["note"]` 后，按钮可调用 `bench.requestAction("add-note", { note: textarea.value })`。第一个参数是动作 ID。独立网页会展示目标和参数，用户确认后才提交。工作台包含自定义视图时，点击表格行按钮也需要确认。
3. 修改已有工作台时，先用 `get_workbench` 取回定义。调用 `preview_workbench_draft` 预览，再用原 ID 调用 `save_workbench` 保存，地址保持不变。打开网页检查脚本交互。

## 从空白表单创建 GitHub Issue 并追加评论

使用已授权的私有测试仓库。将有该仓库 Issues 读写权限的令牌放在运行器环境变量 `GITHUB_MCP_TOKEN` 里。在 `sources.local.json` 加入以下连接并重启运行器。已配置下方发布排查台时，只需在原连接的 `write` 列表里加上 `add_issue_comment`。[GitHub 令牌设置](https://github.com/settings/personal-access-tokens)

```json
{
  "github": {
    "url": "https://api.githubcopilot.com/mcp/",
    "headers": {
      "Authorization": "Bearer ${GITHUB_MCP_TOKEN}",
      "X-MCP-Toolsets": "issues"
    },
    "write": ["issue_write", "add_issue_comment"]
  }
}
```

将下面请求中的 `YOUR-OWNER/YOUR-REPO` 换成测试仓库。

> 用 MCP2bench 的 `list_source_tools` 确认来源 `github` 可用 `issue_write` 和 `add_issue_comment` 写入，用 `issue_read` 读取。取 `get_workbench_design` 的 `issuePreset`，把每项调用和回执链接的目标仓库都改成 `YOUR-OWNER/YOUR-REPO`。预览并保存空白表单，给我地址。由我在网页提交。

填写标题、正文和可选的评论，草稿预览在本地实时更新。点击「核对并创建 Issue」，核对仓库和参数后确认。收到回执后可直接打开新 Issue。需要评论时，点击「核对并添加评论」单独确认，表单会从创建回执或其中的链接取得新 Issue 编号。点击「读取 Issue 详情」从 GitHub 读回标题、正文、链接和评论数。重开原地址即可从空白表单开始。

取消会保留草稿。评论被拒时可以修改内容，只重试评论。没收到写入回执或取不到编号时，先到 GitHub 核对，再决定是否重试。核对方法见[验收](#验收)。

## 搭建 GitHub 发布排查台

创建有源仓库 Actions 读权限和目标仓库 Issues 读写权限的 GitHub 令牌，将其放入启动运行器的环境变量 `GITHUB_MCP_TOKEN`。[GitHub 令牌设置](https://github.com/settings/personal-access-tokens)

在 `sources.local.json` 中加入下面的连接，然后重启运行器。保留配置里的环境变量引用。通过 `write` 列表允许已保存工作台上的动作调用 `issue_write`。已配置上方表单时，将原连接的 `X-MCP-Toolsets` 改为 `actions,issues`，保留原来的 `write` 列表。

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

用 `list_source_tools` 检查 `actions_list`、`issue_read` 和 `issue_write`。运行器会提示缺少的环境变量，或指出授权出错的连接。工具未声明只读时，可以用可选的 `read` 列表补充已确认只读的工具名。[GitHub MCP Server](https://github.com/github/github-mcp-server)

在请求中把 `YOUR-OWNER/YOUR-REPO` 换成你有写权限的目标仓库。

> 用 MCP2bench 的 `get_workbench_design` 取 `buildPreset`。保留 `openai/codex` 构建查询，把所有 Issue 调用和回执链接的目标仓库改成 `YOUR-OWNER/YOUR-REPO`。预览、保存并给我地址，由我在网页提交。

按分支或事件筛选，选中失败构建，核对来源链接。点击「核对并创建 Issue」，检查目标仓库、标题和正文后确认。标题取自构建的 `display_title`，正文是这条构建的 `html_url`。可以打开回执链接，也可以点击「读取 Issue 详情」回读。

示例从 `blocking-ci.yml` 最近完成的 30 次构建中筛出失败项。如果没有失败项，选一条近期有失败记录的工作流，更新查询中的 `resource_id`。

<details>
<summary>另一个例子，使用带行操作的表格汇总两个仓库</summary>

> 用 MCP2bench 汇总 `openai/codex` 和 `microsoft/vscode` 各自最近完成的 20 次构建中的失败项，按仓库或分支筛选。每行可以在 `YOUR-OWNER/YOUR-REPO` 创建排查单，正文带该行的原构建链接。先预览，再保存并给我地址。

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
          "workflow_runs_filter": { "status": "completed" }
        },
        "resultPath": "/workflow_runs",
        "where": { "path": "/conclusion", "equals": "failure" },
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
          "workflow_runs_filter": { "status": "completed" }
        },
        "resultPath": "/workflow_runs",
        "where": { "path": "/conclusion", "equals": "failure" },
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

`queries` 按声明顺序合并记录，单次查询用 `query`。`rowFields` 补上源工具省略的字段，例如仓库名。示例用 `workflow_runs_filter.status: "completed"` 查询已完成的构建，运行器再用 `where` 保留 `/conclusion` 等于 `"failure"` 的记录。每个仓库可能返回 0 到 20 条记录。

数组和字段路径采用 JSON Pointer。省略 `resultPath` 时使用工具的整个返回值。筛选选项来自当前记录的文本字段。动作的 `args` 提供固定值，`rowArgs` 从点击的记录取值。用原构建链接这类在整张表中稳定且唯一的字段作 `rowKey`。

</details>

## 配置行操作反馈

在动作中添加 `feedback`，可以决定独立网页的结果页显示什么。运行器按顺序查找 `when.path` 指向的工具返回值与 `when.equals` 完全相等的第一条规则。每条规则都要写 `message`，也可用 `resultUrlPath` 指向同一份返回中的 HTTP(S) 链接。链接缺失或无效时，页面仍显示文字。没有规则匹配时，页面提示已收到工具返回，业务结果仍需核对。预览和保存只校验规则结构，不执行动作。

以 DBHub 反馈复核台为例，使用带参数的 `UPDATE … RETURNING review_state`，只更新选中的待复核记录。在动作中加入以下规则，分别根据返回的复核状态或零行更新显示文字。[DBHub 返回格式](https://github.com/bytebase/dbhub/blob/main/docs/tools/execute-sql.mdx#response-format)

```json
{
  "feedback": [
    { "when": { "path": "/data/statements/0/rows/0/review_state", "equals": "reviewed" }, "message": "已复核" },
    { "when": { "path": "/data/statements/0/count", "equals": 0 }, "message": "本次未更新记录" }
  ]
}
```

如果工具用 `status: "created"` 表示创建完成，并在 `url` 返回新建 Issue 的地址，可以用一条规则同时显示文字和链接。

```json
{
  "when": { "path": "/status", "equals": "created" },
  "message": "已创建排查单",
  "resultUrlPath": "/url"
}
```

上面汇总两个仓库的表格直接在动作上配置 `resultUrlPath: "/url"`，用于打开新建的 Issue。沿用这一配置的工作台仍能从原地址打开和使用。动作配置了 `feedback` 时，结果页的文字和链接由匹配的规则决定。

## 使用已保存的工作台

让 Agent 用 `open_workbench` 打开已保存的工作台。构建排查示例的 ID 是 `github-builds`，汇总两个仓库的表格是 `release-triage`。在宿主内置浏览器或本地浏览器中打开返回的链接。收藏页面加载后地址栏里的地址。这个地址和 `list_workbenches` 返回的链接都不绑定对话。

当 Codex 提供对话编号时，`save_workbench` 和 `open_workbench` 还会返回临时协作链接 `collaborationUrl`。通过它打开网页，即可向本次对话提问。链接有效期为 8 小时，运行器重启后立即失效。筛选不会改变收件方。要换对话或更新链接，请在目标对话里让 Codex 重新打开工作台。

当表格和自定义视图在同一页时，从任意一处选择记录，两处都会同步更新。筛掉已选记录后，两处都会清空选择。

在汇总两个仓库的表格按仓库或分支筛选后，选择一条失败构建并点击「创建排查单」。打开 GitHub 结果链接，核对 Issue 正文里的构建链接。如果结果不确定，先到 GitHub 核对再重试。

用相同的数据目录、连接配置和端口重启运行器。原地址仍能打开已保存的工作台，并从数据源读取当前数据。

### 向 Agent 提问

每张工作台的标题栏左侧都有首页入口和当前标题，右侧是「标注」和「问 Agent」。整页自定义视图也保留这些入口。平时选记录、筛选都不会弹出输入框。点击「问 Agent」就能直接写问题，再点一次收起。在同一页重新展开时，文字和选区都在。

| 想交给 Agent 的内容 | 怎么操作 |
| --- | --- |
| 界面元素 | 点击「标注」，再点单元格、表头、链接、筛选器、按钮或组件。点自定义组件里的柱形也不会触发筛选。普通表格点「整行」，表格与自定义视图并排时点行首的单选框。 |
| 局部截图 | 在「标注」模式中拖动，松开后预览框内的 PNG。可以跨自定义组件和预置组件截图。顶层自定义视图不支持截图，可单击选取整个视图。要带上记录，请先选中记录再进入标注。 |
| 原文摘录 | 在标注模式外，选中同一预置组件或自定义组件内的文字，点击「摘录选中文字」。草稿会保留原文和已配置的来源信息。整页自定义查询示例用「引用选中段落」。 |

标注时，内容区的控件不会执行原操作。用键盘时，按 Tab 移到目标，按 Enter 或空格键选取。焦点在表格行首的单选框上时，按上下方向键可标注相邻行，当前记录保持不变。

选好后草稿自动展开，可核对预览、补充说明。标注时直接再点或再拖就能换选。「清除选区」只移除选区，保留文字。按 Esc 或点击「退出标注」可恢复浏览并保留草稿。截图失败时也会保留原选区。后续更改筛选条件不会改变标注时的记录和筛选条件。

可以只发文字、只发选区，或一起提交。核对草稿后再选择如何交给 Agent。

- 「复制问题」会保留草稿。复制后请粘贴到目标对话。如果浏览器拒绝写入剪贴板，手动复制页面选中的完整消息。没有关联对话或协作链接已失效时，只提供复制。
- 「发送给 Codex」会调用 `codex queue`。请先核对目标对话编号末六位。「已受理」表示命令执行成功，页面会清空草稿，收件和回复请到原对话核对。发送失败或结果不确定时，原稿会保留，运行器不会自动重发。先到原对话核对，再决定是否复制或重试。

有选区时，消息会附上临时引用。接入同一运行器的 Agent 可用 `read_workbench_selection` 读取选区内容或原始 PNG。引用在 10 分钟后或运行器重启时失效。

## 本地设置

| 环境变量 | 用途 |
| --- | --- |
| `WORKBENCH_DATA_DIR` | 保存工作台定义和连接，默认 `.workbench/`。 |
| `WORKBENCH_PORT` | 设置网页和 MCP 端口，默认 `4321`。 |
| `WORKBENCH_SOURCES` | 指定连接配置文件，默认 `sources.local.json`。 |

## 验收

[GitHub Actions](.github/workflows/ci.yml) 会在创建或更新 PR、推送到 `main` 时，在 Ubuntu 和 Node.js 24 环境中运行 `npm ci` 和 `npm test`。开发时可在本地运行 `npm test`，尽早发现问题。下文的真实 MCP 和桌面验收另行执行。

`npm test` 使用本地模拟的外部 MCP 和 jsdom，从公开的 MCP 和网页入口验证预览、保存、筛选、按需读取、失败重试、双向选择、复制摘录和问题、动作参数校验及重启后重开。调用测试在本机模拟逐次确认、取消、评论被拒、回执丢失和回读失败，不写入 GitHub。测试用临时程序记录 Codex 命令参数。核对实际收件时，用两条 Codex 对话分别打开同一张工作台，等本轮回复结束，再从两个网页发送不同的问题，到各自的原对话核对消息和回复。

用 `node --test test/openai-docs.live.js` 联网验证公开 OpenAI 文档 MCP 的固定表格、预置查阅台和自定义查询示例。网页使用 jsdom，剪贴板由测试模拟。

### 浏览器只读验收

在 Cursor 本地工作区让 Agent 搭台，在 Chrome 宽窄窗口检查独立网页。授权用受控测试来源，[公开文档查阅台](docs/openai-docs-workbench.md)无需凭据和写入。

1. 用新运行器检查空首页。在测试来源连接页核对来源、连接方式、可见的账号信息、只读工具和分开的查询及写入选项。检查拒绝访问后的恢复提示。
2. 让 Agent 用 `get_workbench_design` 预览、保存并重开 `searchPreset` 和 `searchExample`。从标题栏返回首页，按标题重开两张工作台。搜索、点开章节时提问框应保持收起。写下问题，收起再展开核对草稿。
3. 在预置查阅台摘录一段原文。进入「标注」，点击另一条结果，确认正文没有切换，再拖动截取几行。每次选好都复制到接入同一运行器的对话，请 Agent 用 `read_workbench_selection` 读回。逐字核对摘录、标题、链接和提交时的搜索词，核对点选的结果及截图与预览是否一致。按 Esc 后检查草稿。只改预置布局，保存后从原地址重新搜索。
4. 给表格加上自定义视图，分别从两处选择记录，筛掉所选记录后检查两处是否都取消选择。省略表格后再验一次。框选碰到顶层自定义视图时，应提示改用点选并保留原稿。

### 可选的 GitHub 验收

在 Cursor 预览、保存并重开 `buildPreset` 和 `issuePreset`，分别在宽窄窗口检查独立网页。对带文本的操作，在核对时取消并确认没有写入。

在 Cursor 按[局部改造示例](#给已有布局添加自定义组件)更新两张工作台，对比改造前后的 ID、查询、筛选、记录键和调用。在 Chrome 从原地址打开，分别检查宽窄布局。进入「标注」，点选柱形且不触发筛选，跨趋势图和列表框选截图。退出标注后再摘录预览文字。复制引用后用 `read_workbench_selection` 逐项核对。

使用已授权的私有测试仓库。本次改造验收只创建两条 Issue，不发评论。

1. 在 `trendPreset` 按分支和事件筛选，切换日期再清除，检查列表、柱形和详情是否一致。选择一条失败构建，第一次核对时取消并确认没有写入。检查目标、标题和来源链接后确认创建一次。
2. 在 `markdownPreset` 填写唯一标题和多行 Markdown 正文，评论留空。第一次核对时取消，确认草稿仍在且没有写入。核对原文后确认创建一次。
3. 分别读回 Issue，与 GitHub 对照编号、标题和正文。检查构建链接和 Markdown 原文，包括换行。重启运行器后重开原地址，确认数量不变。
