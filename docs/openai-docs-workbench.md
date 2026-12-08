# 搭建 OpenAI 文档查阅台

先启动 MCP2bench，再把运行器接入 Cursor 或 Codex。[启动步骤](../README.zh-CN.md#启动并接入宿主)

在 `sources.local.json` 的顶层加入下面的连接，保留已有条目，然后重启运行器。这个公开 MCP 无需令牌。[OpenAI Docs MCP](https://developers.openai.com/learn/docs-mcp)

```json
{
  "openai-docs": { "url": "https://developers.openai.com/mcp" }
}
```

在 Agent 中发一句需求。

> 用 MCP2bench 搭一张「MCP 文档查阅」工作台，从 OpenAI 文档搜索 MCP Streamable HTTP，展示 3 条结果的文档标题、所在章节和原文链接，先预览再保存。

`list_source_tools` 会列出只读工具 `search_openai_docs`。用 `preview_source_tool` 试读，传入 `{"query":"MCP Streamable HTTP","limit":3}`。结果数组在 `/hits`，标题、章节、链接分别取 `/hierarchy/lvl1`、`/hierarchy/lvl2`、`/url`。部分结果没有章节。

草稿预览通过后，如果宿主提示确认，允许这次保存。打开 `save_workbench` 返回的网址，核对表格里的标题和链接是否与查询结果一致。运行器在线时，可以结束对话后从同一地址继续查阅。

也可以在项目目录运行 `node --test test/openai-docs.live.js`，直接验证真实文档 MCP 的发现、试读、预览、保存和网页显示。测试使用临时目录，需要联网。
