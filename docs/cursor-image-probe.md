# Cursor 裁剪图实测

2026-12-08，在 Cursor 3.30.14 桌面端的 Desktop-Test 项目中用 Grok 4.7 High Fast 验证。Agent 在一个新对话里调用 MCP 工具打开临时内嵌工作台。每种方式使用一张 456 × 105 像素的 PNG，随机六字符标记只绘制在像素里。打开工具的结果、消息正文、图片替代文字和引用都不含标记。每次发送都由测试者点击预览旁的确认按钮触发。Cursor 无额外确认弹窗。

| 方式 | 原对话里的结果 | Agent 的回复 |
| --- | --- | --- |
| `ui/message` 附带文字和 PNG，先后顺序各试一次 | 产生文字消息，没有图片附件。文字在首项的请求返回 `{}` | 两次均为 `NO_IMAGE`，图中分别是 `Y6RHF4`、`PQKGCR` |
| `ui/update-model-context` 携带 PNG，随后用 `ui/message` 发送纯文字 | 上下文请求被 Cursor 拒绝，错误为 `MCP error -32000: Invalid model context`。后续仅出现文字消息 | `NO_IMAGE`，图中是 `MSWEC9` |
| 确认后将 PNG 交给 MCP 工具暂存，再由 `ui/message` 将引用发到同一对话。Agent 调用 MCP 工具以 `image/png` 读取裁剪图 | 对话消息显示引用和读取提示，展开工具卡片可见调用参数 | 精确回复 `LWHW8G`，与裁剪图一致 |

Cursor 的 MCP Apps 握手未公布 `message` 或 `updateModelContext`。实测 `ui/message` 可送达文字。取图工具能把裁剪图交给同一对话的模型。Cursor 的消息气泡和展开的工具卡片均未显示图片附件。框选验收可以用同一对话的工具调用和准确读图结果核对模型收图。

## 复现

1. 给测试项目接入只监听本机的临时 MCP 服务。注册一个打开内嵌应用的工具，工具结果只返回普通文本。通过 `ui://` 资源展示多个有随机标记的 PNG 预览，把标记仅绘制在像素里，给每张图独立的确认按钮。
2. 在 Cursor 新建对话，让 Agent 用该工具打开应用并等待。点击直接分享按钮，用 `App.sendMessage` 发送文字和标准 `image` 内容块。另测 `App.updateModelContext` 只传图片，再用 `App.sendMessage` 发送纯文字。每条文字都要求报告图片里确切的六个字符，无图则回复 `NO_IMAGE`。
3. 点击工具取图的确认按钮。用 `App.callServerTool` 把选中的 PNG 字节交给临时 MCP 服务，工具返回随机引用。用 `App.sendMessage` 把引用和读取提示发到原对话。让 Agent 用引用调用读取工具，工具结果只返回原 PNG 的 `image` 内容块。展开工具卡片，核对原对话中的调用和回复，再与预览里的标记比较。

对应工单 [#11](https://github.com/Straytime/mcp2bench/issues/11)。接口见 [MCP Apps 消息](https://apps.extensions.modelcontextprotocol.io/api/interfaces/app.McpUiMessageRequest.html) 和 [MCP Apps 模型上下文](https://apps.extensions.modelcontextprotocol.io/api/interfaces/app.McpUiUpdateModelContextRequest.html)。

## 已保存工作台验收

2026-12-08，在 Cursor 3.30.14 的同一个 Grok 4.7 High Fast 对话里，用 `open_workbench` 打开本机合成数据工作台 `region-fixture`，再从同一张工作台提交三次。

| 提交 | 实际结果 |
| --- | --- |
| 纯文字 | Agent 回复 `TEXT-OK-387`，工作台显示已交给当前对话。 |
| 字段和注释 | 点选 `canary-24` 这一行的「分支」。Agent 回复 `分支 canary canary-24`。 |
| 框选截图和注释 | 裁剪跨过校验码和状态两列，只包含中间一行校验码及右侧部分中文。Agent 使用消息中的同一个引用读取 `159 × 21` 像素 PNG，回复 `HFK6W4 right`，与确认预览一致。工作台显示裁剪图引用已交给当前对话。 |

Cursor 对话显示注释、裁剪图引用以及取图工具卡。工具结果用一块 `image/png` 内容把图片交给 Agent。对应工单 [#14](https://github.com/Straytime/mcp2bench/issues/14)。
