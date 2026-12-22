# 搭建 OpenAI 文档查阅台

先启动 MCP2bench，再把运行器接入 Cursor 或 Codex。[启动步骤](../README.zh-CN.md#启动并接入宿主)

在 `sources.local.json` 的顶层加入下面的连接，保留已有条目，然后重启运行器。这个公开 MCP 无需令牌。[OpenAI Docs MCP](https://developers.openai.com/learn/docs-mcp)

```json
{
  "openai-docs": { "url": "https://developers.openai.com/mcp" }
}
```

## 交互查询和原文摘录

在 Cursor 本地工作区或 Codex 中发一句需求。

> 用 MCP2bench 搭一张 OpenAI 文档查阅台，让我反复搜索，点开结果在原页读章节，再选中一段原文交给 Agent。请先试读真实数据，用 `get_workbench_design` 的 `searchPreset` 预览、保存并重开，给我网页地址。

### 搭台时检查

1. 用 `list_source_tools` 确认 `openai-docs` 中的 `search_openai_docs` 和 `fetch_openai_doc` 都可只读调用。用 `preview_source_tool` 试读 `search_openai_docs`，传入 `{"query":"MCP Streamable HTTP","limit":5}`。
2. 从 `hits` 选一条有 `anchor` 的记录。用实际的 `url` 和单独的 `anchor` 试读 `fetch_openai_doc`。只给带 `#` 的链接仍可能返回整页。示例对没有锚点的记录传空字符串，显示整页。正文按原文显示，保留 Markdown。
3. 调用 `get_workbench_design({"section":"searchPreset"})`。取出返回的 `searchPreset` 作为 `workbench`，依次调用 `preview_workbench_draft` 和 `save_workbench`。预览时记录为空，网页等待用户提交关键词。用 `open_workbench` 重开 `openai-docs`，核对保存和重开返回的 `url` 一致。

### 在 Chrome 宽窄窗口核对

1. 打开工作台，从标题栏左侧返回首页，按标题重开。右侧应有「标注」和「问 Agent」。搜索 `MCP Streamable HTTP`，点开带锚点的条目，对照试读结果核对标题、链接和正文。换一条结果，正文应随之更新，提问框保持收起。窄窗口下列表和正文上下排列，搜索框仍可用。
2. 点击「问 Agent」，直接输入问题。再点一次收起，换一条结果后重新展开，核对问题还在。点击「复制问题」，将消息粘贴到目标对话，核对工作台 ID 和问题原文。
3. 先编辑搜索框但不提交。选中一段正文，点击「摘录选中文字」。换搜 `Structured Outputs` 并打开新结果，确认草稿仍保留原摘录及来源。
4. 点击「标注」，单击另一条结果，确认预览换成该条记录，正在阅读的正文不变。保持标注模式，拖动框住正文中的几行，松开后应只预览框内画面。按 Esc 恢复阅读，截图和文字仍在。点击「清除选区」只移除截图。

摘录、点选、框选每次完成后，**换选或清除前**点击「复制问题」，粘贴到接入同一运行器的对话。请 Agent 在十分钟内调用 `read_workbench_selection`，分别核对原文、标题、链接和当时提交的搜索词，点选记录的内容，以及 PNG 的尺寸和画面与预览是否一致。可删掉问题文字，单独复制选区。使用 Codex 协作链接时，另见[发送与收件核对](../README.zh-CN.md#向-agent-提问)。

### 改布局和试用整页自定义视图

1. 请 Agent 用 `get_workbench` 读取 `openai-docs`，只把 `preset.children[1].type` 从 `split` 改为 `stack`。用原 ID 预览并保存，调用 `open_workbench` 核对原网址。即使在宽窗口，列表与正文也应改为上下排列。
2. 重开原网址，确认搜索框为空，仍能查询。试搜一串无匹配的字符，检查无结果提示。可临时在浏览器开发者工具切换离线状态，确认失败时没有旧正文，恢复联网后点击搜索或原条目重试。
3. 让 Agent 从 `get_workbench_design` 读取 `design` 和 `searchExample`，用后者预览、保存并重开 `openai-docs-search`。确认整页自定义视图保留公共标题栏。搜到正文后用「引用选中段落」摘录并读回。进入「标注」，尝试在视图内框选，应提示改用点选并保留原稿。单击选取整个视图，退出标注后再操作搜索框。

## 固定查询表格

如果只查固定关键词，在 Agent 中发这条需求。

> 用 MCP2bench 搭一张「MCP 文档查阅」工作台，从 OpenAI 文档搜索 MCP Streamable HTTP，展示 3 条结果的文档标题、所在章节和原文链接，先预览再保存。

`list_source_tools` 会列出只读工具 `search_openai_docs`。用 `preview_source_tool` 试读，传入 `{"query":"MCP Streamable HTTP","limit":3}`。结果数组在 `/hits`，标题、章节、链接分别取 `/hierarchy/lvl1`、`/hierarchy/lvl2`、`/url`。部分结果没有章节。

草稿预览通过后，如果宿主提示确认，允许这次保存。打开 `save_workbench` 返回的网址，核对表格里的标题和链接是否与查询结果一致。进入「标注」，按 Tab 移到链接，按 Enter 选取，确认没有跳转。再点「整行」替换选区，按 Esc 恢复浏览。运行器在线时，可以结束对话后从同一地址继续查阅。

## 自动回归

- `npm test` 使用本地模拟的外部 MCP，覆盖搜索、点开章节、空结果、失败重试、摘录和读回。
- `node --test test/openai-docs.live.js` 使用临时目录和真实文档 MCP，验证固定表格、`searchPreset` 和原有的自定义视图 `searchExample`。交互测试用 jsdom 和模拟剪贴板，换两组关键词，核对真实正文、摘录读回和原地址重开。预置示例还会验证更改布局后可以搜索和摘录。真实鼠标选区、系统剪贴板和宿主收件按上方浏览器步骤核对。
