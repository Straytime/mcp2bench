2026-12-07 16:36:16（Asia/Singapore，UTC+08:00）

# MCP2bench 项目交接

交给第一次接触本项目、手上只有这份文档的 coding Agent。请把本文作为从空目录重建和继续开发的依据。正文包含产品约定、接口、数据格式、示例和验收标准，可单独阅读。历史验证和实现描述以编写时为准，接手后请重新核对运行环境和外部服务。如果之后拿到代码或 Git checkout，再以实际分支、PR、Issue 和测试结果校准。

## 1. 项目为何存在

用户在 Agent 中接入了一组 MCP 工具后，常用的工作仍要反复用自然语言交代。例如，每天查一批待检查事项、筛选几条、更新状态。MCP2bench 希望让用户在已有的 Agent 里说一次需求，把这些数据和操作组织成一张以后能直接打开和使用的网页。MCP 是发现和调用这些工具所用的协议。

**项目名统一为 MCP2bench，Skill、CLI 和 MCP 注册名是 `mcp2bench`。** 最早的点子名是 “MCP to workbench”。它面向多种 Agent 宿主。Codex 桌面是实际验收过的宿主，Cursor、Claude Code 是早期举例，产品设计不以某一家为前提。

早期调研参考了 Retool 的 MCP 应用构建和 Claude Artifacts 的可交互制品。MCP2bench 的着力点是让用户留在已有 Agent 入口，把重复工作沉淀成本机可继续使用的工作台。[Retool](https://docs.retool.com/changelog/mcp-in-app-builder) · [Claude Artifacts](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them)

目标是让 Agent 能把此前未为本项目适配过的真实 MCP 做成可视化、交互式、持久化的业务工作台。能否完成某个任务取决于外部 MCP 是否提供所需的数据和业务操作，以及现有组件能否承载用户要做的事。MCP 只返回文本但文本里有需要的数据时，Agent 可以写解析和整理逻辑。缺关键数据或操作时，应先说明缺口，并给出手头工具能做到的方案。

当前已经用多套真实 MCP 跑通搭建与独立使用，但组件范围还有限。这里的通用性是**用同一套配置和运行器支持不同工具**，由 Agent 理解业务再搭台。当前没有把任意工具参数自动生成表单的能力。

## 2. 已对齐的用户故事

1. 用户装好 MCP2bench 后，在原来的 Agent 对话里发起需求。可以说「把这套 MCP 做成工作台」，也可以问「我现有的 MCP 哪些适合做工作台」。首版以本机个人工作台为范围。
2. 用户明确请搭建时，初始需求是可选的。Agent 应提出一个具体、可反复使用的用途和简短的页面预设，然后开工。用户只让 Agent 看有哪些机会时，先给候选和理由，由用户选中再搭。
3. 优先用一套外部 MCP 完成业务闭环。一个工作台或按钮可以组合多套 MCP，前提是用户的任务确实需要。代码编排工具调用是原始灵感之一。
4. Agent 发现**运行器能用**的工具、试读实际返回、搭草稿、预览并保存。用户拿到独立地址，之后自己看数据、筛选、点按钮。关闭 Agent 后，本地服务在线且外部 MCP 可用，业务操作仍能运行。
5. 用户之后可以用对话改工作台，也可以交代 Agent 在工作台里办事。「把这几条标为待检查」是一次业务操作，优先复用已有按钮对应的动作，也可用已授权的其他外部 MCP 工具。「加个按钮，以后都能这么做」才是工作台变更。
6. **工作台是人和 Agent 共享的工作界面。** 用户当前指向哪张表、选中了什么、输入了什么、刚才的操作有没有成功，应尽量让 Agent 能读到。宿主支持发回当前对话时，直接走宿主能力。发不出去时，保存原请求，Agent 仍可主动读取。复制粘贴不能算已实现直发。

产品边界始终是预置前端组件、同一个轻量运行器和 MCP 驱动。业务数据、计算和写入由外部 MCP 提供。Agent 可以改布局、字段映射、脚本和按钮。每张工作台共用运行环境，避免为每个业务搭独立后端。用户也明确收回了做独立桌面启动器的方向，希望入口留在已有 Agent 和网页里。

## 3. 当前实现如何分工

| 角色 | 当前职责 |
| --- | --- |
| 宿主 Agent | 读需求、发现工具、提出预设、写配置和脚本、调用预览和保存工具。宿主不需要提供 JavaScript 执行器或 Code Mode。 |
| MCP2bench Skill | 搭建和编辑的操作指引。包括如何发现工具、复用连接、预览草稿、执行或处理已有请求。宿主要单独加载这份 Skill。 |
| MCP2bench MCP 与 CLI | 一套编辑和操作工具，两种调用入口。直接注册 MCP 是首选。宿主当前对话拿不到 MCP 工具但能用本机终端时，CLI 可以调用同一服务。当前 MCP 服务只提供各工具的描述和参数，初始化没有下发完整流程指引。 |
| MCP2bench 本地运行器 | 保存工作台、校验配置和工具绑定、渲染网页、执行脚本和外部 MCP 调用。用 Node.js 和 Express，脚本由 QuickJS 执行。 |
| 外部 MCP | 运行器实际连接的服务，提供数据、计算或写入。这个名称覆盖有操作、无数据表的 MCP。 |

**搭建的主路径**是 `list_source_tools` → 按需 `preview_source_tool` → `preview_workbench_draft` → `save_workbench`。编辑已有工作台先用 `get_workbench`，保留同一个工作台 ID 和无需修改的面板。预览和保存只执行真实的读查询，表格行上的业务动作留给用户明确触发。预览不落盘，校验或查询失败也不会覆盖已有定义。保存返回独立 URL。

**定义的两种写法**可以在同一 JSON 内混用。直接绑定把一个外部 MCP 工具的返回映射到预置组件，行操作可从当前记录取参数。脚本绑定先声明可调用的工具及读写用途，再用 `mcp.call(工具别名, 参数)` 解析文本、转换数据、做判断、串联查询或写入。查询只能读。动作可以读写，如先写入再读回确认。脚本里的调用给写作者看是同步形式，实际网络调用由运行器执行。组件目前是表格和文本，操作入口是表格行按钮。表格筛选处理的是已经取回的行。

**运行与持久化**分三层。工作台 JSON 保存布局、脚本和绑定，默认在 `.workbench/boards/`，更新同一个 ID 会覆盖现版。连接配置、授权材料和交互状态也落本机。业务记录仍在外部服务，由 MCP 提供实时读取和写回。关闭网页、结束聊天或重启运行器后，要沿用原数据目录以及端口才能从原地址找回工作台。当前没有跨设备同步、协作发布或工作台版本历史。用户从首页找台，Agent 用 `list_workbenches`。

### 工作台 JSON 与执行规则

- 工作台定义是 `{ id, title, panels }`。每个面板有 `id`、`title`、`type` 和 `query`。`type` 取 `text` 或 `table`。表格增加 `rowKey`、`columns` 和可选的 `actions`。列是 `{ label, path, format? }`，格式是 `text` 或 `badge`。用 JSON Pointer 表达字段路径，如 `/owner/name`。表格查询必须返回数组，行键必须是唯一的字符串或数字。
- **直接绑定**的查询是 `{ source, tool, args?, resultPath? }`。它从外部 MCP 的返回值取指定路径，缺省使用完整返回。直接绑定的行操作是 `{ id, label, source, tool, args?, rowArgs?, when? }`。`rowArgs` 把工具参数名映射到当前行的 JSON Pointer。`when: { path, equals }` 可以按行决定动作是否可执行。直接绑定的动作按写用途校验。行按钮仅做查询时，用脚本绑定声明为读。
- **脚本绑定**以 `{ script, calls }` 替代单工具绑定。每个声明是 `{ id, source, tool, usage }`，用途为 `read` 或 `write`。动作外层仍有 `id`、`label` 和可选 `when`。脚本是接收 `input` 和 `mcp` 的 JavaScript 函数体，例如 `return mcp.call("search", { query: "MCP" });`。行数据在 `input.row`。运行器在 QuickJS 里执行脚本，`mcp.call` 只允许已声明的别名。查询只能声明读工具。
- **预览和保存走同一套查询。** 校验 JSON 结构、工具、读写用途、参数和真实返回。表格查询形状不对时，错误里应有失败的面板 ID。保存通过后再用临时文件替换目标 JSON。点按钮时由运行器重新找到当前行，并校验动作条件和调用参数。
- **操作结果保留已发生的写入。** 返回 `{ ok, value?, error?, writes }`。每个写入有 `{ source, tool, status }`。发出调用后先记为 `unconfirmed`，得到 MCP 的成功结果再记为 `confirmed`。写成功但后续检查失败时，返回 `ok: false` 和已经确认的写入。页面同时显示结果、写入状态和错误。业务状态可读回外部 MCP 或直接在外部服务核对。

## 4. 两段 MCP 连接为何要分清

一段是**宿主 Agent → MCP2bench MCP**，用于搭建、打开、读取或修改工作台。另一段是**MCP2bench 运行器 → 外部 MCP**，用于实际读写。宿主里能调用的某套工具，运行器未必能独立访问。把两段连通与否混在一起，是早期验收最常见的误判。

- **能复用的是可取得的连接资料。** Agent 能获取公开地址、本机启动命令或运行器可用的凭据引用时，调用 `add_source_connection`。运行器校验与复用连接，配置一次后多张工作台可用。没有通用的跨宿主工具发现、OAuth 会话继承或凭据转交机制。
- **需要用户介入时给可用的页面。** 「MCP 连接」页支持选取已有配置文件并导入其中一条、填写远程 Streamable HTTP 地址或本机启动命令、确认 Agent 提交的本机命令或带请求头的连接。缺凭据时页面给出对应字段。支持的 OAuth 服务用「前往服务授权」跳到服务方页面，再返回 MCP2bench。用户无需手改配置文件或把令牌发给 Agent。
- **OAuth 现状。** 已实现运行器自有 OAuth 流程，范围是允许客户端自动登记的服务。可本地保存凭据，有刷新凭据时可续期。Notion 实测只到官方登录页以及取消后返回，真实账号授权后的读写和过期续期没有验完。另一次重启后独立读写是用本地 Memory MCP 完成的，两项证据不要混写。
- 曾考虑由宿主正式委托已有授权，或让两边共用一个独立的连接服务。前者取决于宿主与服务方接口，后者会改变部署方式。本项目采用的是导入连接配置并在必要时由用户单独授权，其他方案没有实现。

一个连接有一个供工作台引用的名字。远程用 `{ type: "http", url, headers? }`，本机用 `{ type: "stdio", command, args?, cwd?, env? }`。可选的 `read` 和 `write` 列表可覆盖默认判断。默认把带 `readOnlyHint: true` 的工具作为读工具，其余按写工具处理。用 MCP SDK 连接、发现和调用工具，用 Ajv 校验参数。结果优先使用 `structuredContent`，其次取文本，文本可解析为 JSON 时给脚本解析后的值。连接失败和列工具失败分开呈现。

用 `${MY_SERVICE_TOKEN}` 一类变量引用表达凭据。运行器从自己的环境或用户在连接页填的私有字段读取。HTTP 已带授权头时按该头调用，需要运行器自行授权时由 MCP SDK 发起流程，使用本机 `/oauth/callback`。连接页需能处理 `confirmation_required`、`authorization_required` 和 `credentials_required`，再检查结果。导入文件可接受连接名映射，以及用 `mcpServers` 或 `mcp_servers` 包起来的映射。

## 5. 网页与对话的关键区别

**独立网页**走本地服务。首页 `/` 只列入口，`/workbenches/<id>` 是工作台自己的页面，老的 `/?board=<id>` 会跳转。早期曾把首页和工作台做在同一个页面，用户明确要求拆开。首页和每张工作台均可由用户主动「安装为应用」。PWA 可以直达对应页面和显示服务停机提示。它的运行环境不能执行本机 CLI，所以启动仍由 Agent 或终端完成。提示页首次需在服务正常时缓存，停机后可复制启动指令，服务恢复后点「重试」。

**内嵌工作台**从当前对话调用 `open_workbench` 打开，宿主以 MCP Apps 渲染工具关联的 HTML。把同一个本地 URL 放进 Codex 内置浏览器仍是独立网页。能直发消息的是宿主为 MCP App 提供的桥接，回复留在原对话。

- 用户点「问 Agent」时，页面先持久化原问题、面板和选中记录。工作台还记录最近的选择、筛选、草稿和操作结果。Agent 用 `get_workbench_context` 读这些信息，用 `complete_workbench_request` 在办完后标记已处理。未指定工作台时可以先找有未完成请求的工作台。
- 宿主有 `ui/message` 时，试着把问题送回当前对话。有 `ui/update-model-context` 且接收成功时，先单独传工作台 ID 和请求 ID，再发用户输入的正文。这两个 ID 足以反查原请求，因此无需在正文里重复面板及选中记录。宿主只能接收正文时，正文末尾会带上两个 ID。这个设计借鉴了宿主原生浏览器批注的体验，用户不应默认看到机器字段。
- 独立网页或宿主不接收消息时，请求保留为待处理。用户可以回到任何已接入 MCP2bench 的 Agent，明确让它处理这张工作台的待处理请求。宿主也可能先把内容送到输入框，由用户确认发送。
- 独立网页内置聊天、流式显示 Agent 回复、用 Agent Client Protocol（ACP）创建或续接会话都曾讨论，未实现。让独立 PWA 主动定位并给某条已打开的宿主对话发送消息，也需要宿主另有接口。原生浏览器圈选是有用的类比和原始设想，尚未做 MCP2bench 专用集成。

**内嵌的实现约定。** `open_workbench` 的工具描述带 `_meta.ui.resourceUri`，指向 `ui://mcp2bench/workbench.html`。以 `text/html;profile=mcp-app` 提供资源和内嵌脚本、样式。工具结果带 `{ id, title, url }`。独立页用 HTTP，内嵌页用 MCP Apps 的工具调用桥接访问仅供 UI 使用的 `interact_with_workbench`。两者共用渲染和交互处理，保存到同一个工作台状态。原型用 esbuild 打包内嵌脚本。

**请求存储。** 先保存 `{ id, panel, rowKeys, message, status, createdAt }`，`id` 为 UUID，初始状态为 `pending`。模型上下文中的引用是 `{ workbench, request }`。宿主接受消息后记为 `forwarded`，Agent 办完后记为 `handled`。当前选区变化走独立状态更新，已提交请求里的 `rowKeys` 始终对应提交时的选择。

外部资料可查 [MCP Apps 消息接口](https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html#sendmessage)、[单独传上下文接口](https://apps.extensions.modelcontextprotocol.io/api/interfaces/app.McpUiUpdateModelContextRequest.html) 和 [Codex 浏览器批注文档](https://learn.chatgpt.com/docs/annotations-extensibility)。Goose 的 Cloudinary 示例、ChatGPT 与 Claude 的开发资料，以及 VS Code 填入输入框的源码提供过先例。MCP2bench 的宿主实测范围见下面的验收记录。

## 6. 试错和验收记录

| 阶段 | 实际证据与结论 |
| --- | --- |
| 早期原型 | 内置发布跟进 demo 验了读取与写回，随后用官方 Filesystem MCP 读写隔离的文本数据，验了文本解析、行操作与原地址重开。两者覆盖的是设定好的场景。早期计划用 Cursor 验收，后来移除了 demo、固定验收启动脚本和特定宿主配置，转到上下文齐全的 Codex 对话做实测。全新运行器为空，实测选手头可用的真实 MCP。 |
| 未提前适配的公开 MCP | 用 OpenAI 官方文档 MCP 搭出「MCP 文档查阅台」。脚本整理真实文档结果，工作台保存后可用原地址重开，「检查文档可读取」按钮能从网页独立调用 MCP。这是只读验证。 |
| 多步和真实写回 | 在隔离仓库用官方 Git MCP 分别读已暂存和未暂存的 diff，把文本解析成表格，再用网页按钮暂存一个文件。用 Git 实际状态核实写回。另用官方 Memory MCP 从零搭「发布检查工作台」，在网页写入检查状态并核对源文件。重启运行器后独立读写也用 Memory 验过。 |
| 搭建过程的阻力 | 初期在未连接本 MCP 的对话里反复写 SDK 调用，外部连接也要重复准备。新增 CLI、连接检查和浏览器接入页减少这段摩擦。Git MCP 曾因本机安装路径权限失败，换隔离临时目录后才运行。公开文档 MCP 一度报网络错误，重连恢复，根因未定位。 |
| 草稿与写入反馈 | 曾出现配置能保存但表格真实返回无法渲染，以及 Git 已写入但后续读回失败导致页面误报整次失败。现在先执行草稿的真实只读查询，保存时再验。动作返回 `ok`、`value` 和 `writes`，分别呈现已确认、待确认和后续失败。整体失败时要看写入记录，再决定如何处理。 |
| 页面入口与 PWA | 首页和工作台拆分后在浏览器验证过独立页面和旧链接跳转。Chrome 验证了安装条件、服务断开提示与恢复重试。 |
| Codex 主动读取 | 先在真实的临时 Codex 会话接入 MCP2bench，Codex 从测试工作台读出一条事先保存、未放进提问的唯一内容。桌面后端也取到了内嵌 HTML。两项都只验证相应环节。当时这条桌面对话还没有加载 MCP2bench，不能据此宣称桌面直发可用。 |
| Codex 桌面直发 | 用户实装 Streamable HTTP MCP。重启 Codex 时，之前随命令会话运行的本地服务也停过，导致配置正确但对话仍拿不到工具。将运行器独立启动，保持在线再重启 Codex。这条对话随后实际出现了 `open_workbench`，侧栏实际显示了工作台。用户在内嵌页面点「交给 Agent」，测试消息进入**同一条对话**并触发回复。Codex 的内置浏览器页面此前确实只产生一条待处理请求。 |
| Codex 上下文分离 | 最初把工作台、面板、选中行、请求 ID 拼在聊天正文尾部。改为单独传两个引用后，真实 Codex 桌面收到的正文只有「MCP2bench 上下文分离验收。」。模型上下文单独带了工作台 ID 和请求 ID。Agent 通过引用查到「官方文档」面板的原请求，并标记为已处理。此次未选行。当前实现支持回查选中记录，但本轮桌面分离测试没有覆盖非空选择。 |

验收中还有两个操作细节。电脑操作权限不允许直接控制 Codex 自身窗口，内嵌 App 展开后可以用专用的 MCP Apps 浏览器控制观察页面和点按钮。旧侧栏会保留原先加载的前端资源，改代码并重启服务后要从**最新一次** `open_workbench` 打开测试。验证宿主直发，证据是同一条对话收到宿主传来的消息，验证上下文分离还要看到两个独立的输入并回查到请求。代码存在、后端拉到 HTML、从 CLI 读到待处理请求都只证明各自的一段。

上下文分离的改动还用临时测试覆盖了五种情况，包括上下文接收、宿主只支持正文、上下文被拒、宿主不支持发送和消息被拒。该临时测试未收入仓库，复验时分开跑项目的自动测试和真实宿主验收。

## 7. 要复现的接口

用同一个本地服务，默认监听 `127.0.0.1:4321`。用 MCP SDK 在 `POST /mcp` 提供 Streamable HTTP 编辑接口，浏览器访问同一服务的网页和 JSON API。表里的参数沿用已验收的原型，问号表示可选。

| MCP 工具 | 输入 | 行为 |
| --- | --- | --- |
| `list_source_tools` | 无 | 读运行器已配置的外部连接、工具、参数结构和许可用途。 |
| `get_source_connections` | 无 | 查看配置和待确认连接，给出连接页链接。无需访问外部服务。 |
| `add_source_connection` | `source, connection` | 导入连接，返回状态和用户可打开的操作页面。 |
| `preview_source_tool` | `source, tool, args?` | 调一次允许的读工具，返回实际值。 |
| `preview_workbench_draft` | `workbench` | 校验未保存的定义，返回 `{ id, panels }` 和各面板渲染数据。 |
| `save_workbench` | `workbench` | 同样校验并执行读查询，通过后保存并返回 `{ id, title, url }`。 |
| `list_workbenches` | 无 | 列出已保存工作台的 `id`、`title`、`url`。 |
| `get_workbench` | `id` | 读完整定义，编辑前使用。 |
| `preview_workbench_panel` | `workbench, panel` | 读已保存面板的数据。文本是 `{ value }`，表格是 `{ rows }`，每行带 `key`、列 `values` 与动作 ID 列表。 |
| `run_workbench_action` | `workbench, panel, action, rowKey` | 运行用户要求的已保存动作，返回结果和写入状态。 |
| `open_workbench` | `id` | 返回地址与 MCP App 所需的结构化结果，支持的宿主可打开内嵌台。 |
| `interact_with_workbench` | `workbench, operation` | 仅对内嵌 UI 可见，复用独立页的读取、动作和状态处理。 |
| `get_workbench_context` | `workbench?` | 指定 ID 时返回面板、请求、当前视图和近期动作。省略时返回各台的未完成请求数。 |
| `complete_workbench_request` | `workbench, request` | 将完成的请求标为 `handled`。 |

浏览器用 `GET /api/workbenches` 列表，`GET /api/workbenches/<id>` 读定义，`GET /api/workbenches/<id>/panels/<panel>` 读面板。独立页用 `GET` 和 `POST /api/workbenches/<id>/interaction` 读写交互，内嵌页用上表的专用 MCP 工具。操作用 `type` 区分 `view`、`read_panel`、`run_action`、`update_context`、`create_request` 和 `mark_forwarded`。`update_context` 接收 `changes`，单条可以是 `selection` 带 `panel, rowKeys`，`filter` 带 `panel, filter`，或 `draft` 带 `panel, text`。

网页入口是 `/`、`/workbenches/<id>` 和 `/connections.html`。连接页用 `/api/connections` 和按连接名的 `check`、`confirm`、`credentials`、`authorize` 子路径完成状态、确认、填凭据和授权。PWA 为首页和每张台分别提供 manifest、ID 和启动路径，通过 service worker 为相关页面的导航缓存一份停机提示。业务查询继续访问在线运行器。

## 8. 从空目录重建与验收

### 实现顺序

1. 建 Node.js 22+ 的 ES modules 项目。原型用 Express、`@modelcontextprotocol/sdk`、`@modelcontextprotocol/ext-apps`、Zod、Ajv、`quickjs-emscripten` 和 esbuild。`WORKBENCH_DATA_DIR` 默认 `.workbench/`，其中 `boards/<id>.json` 存工作台，`interactions/<id>.json` 存交互状态和请求，`connections/` 存本机连接配置和凭据。`WORKBENCH_SOURCES` 可指定预载配置，默认尝试 `sources.local.json`。`WORKBENCH_PORT` 默认 4321。全新启动时工作台和外部连接列表为空。
2. 先接通一套用户自己选的真实 MCP。实现工具发现、读取、真实预览、保存与行操作，再做首页和独立页。设一个薄 CLI，`start` 启动服务，`check` 报告连接结果，`tools` 列出编辑工具，`call TOOL FILE` 从 JSON 文件收参数。文件名为 `-` 时从标准输入收参数。`MCP2BENCH_URL` 可覆盖默认端点。CLI 调的是同一个运行器和同一套 MCP 工具。
3. 建立可复用的 Agent 指引。可以用下面的文字直接指导宿主，或以后把它做成名为 `mcp2bench` 的 Skill。实现浏览器连接页和待处理请求，再给同一套页面接上 MCP Apps 桥接，最后加 PWA 安装和停机提示。

### 可交给宿主的构建指引

> 当用户请你搭建或修改 MCP2bench 工作台，优先调用 MCP2bench MCP 工具，必要时通过本地 CLI 调同一工具。先确认运行器在线，列出运行器可用的外部 MCP 工具，需要时试读。优先选择一套能完成任务的外部 MCP。能取到宿主已有的地址或本机启动参数时导入，需要用户介入时给出对应的连接页。用户只让你找机会时，先给具体候选和理由。请你搭建时，简要说明页面用途，然后生成定义、执行真实只读预览、修复失败并保存。给出独立地址。修改时保留原 ID、未要求变更的面板和已有连接。收到工作台引用时，按工作台 ID 和请求 ID 读保存的原请求。一次业务操作优先复用已有动作，查清每次写入结果，处理完再标记请求。

### 可选的公开 MCP 示例

示例仅用于手动验收，可换成手边任何合适的 MCP。用 `add_source_connection` 提交 `{"source":"openai-docs","connection":{"type":"http","url":"https://developers.openai.com/mcp"}}`，先列工具并确认读权限。下面是完整的 `preview_workbench_draft` 参数，也可以交给 `save_workbench`。更新本文时对这份定义做了真实只读预览，表格和文本均成功。行按钮只读文档，业务写回应另选工具验证。

```json
{
  "workbench": {
    "id": "mcp-docs-index",
    "title": "MCP 文档查阅台",
    "panels": [
      {
        "id": "reference",
        "title": "官方文档",
        "type": "table",
        "query": {
          "calls": [
            {
              "id": "search",
              "source": "openai-docs",
              "tool": "search_openai_docs",
              "usage": "read"
            }
          ],
          "script": "const rows = new Map(); for (const query of ['MCP Streamable HTTP', 'MCP OAuth authorization']) { const result = mcp.call('search', { query, limit: 3 }); for (const hit of result.hits) { if (hit.url) rows.set(hit.url, { url: hit.url }); } } return [...rows.values()];"
        },
        "rowKey": "/url",
        "columns": [
          {
            "label": "文档地址",
            "path": "/url"
          }
        ],
        "actions": [
          {
            "id": "check-doc",
            "label": "检查文档可读取",
            "calls": [
              {
                "id": "fetch",
                "source": "openai-docs",
                "tool": "fetch_openai_doc",
                "usage": "read"
              }
            ],
            "script": "const page = mcp.call('fetch', { url: input.row.url }); if (!page) throw new Error('文档没有返回内容'); return '文档可读取';"
          }
        ]
      },
      {
        "id": "search-sample",
        "title": "连接文档示例",
        "type": "text",
        "query": {
          "source": "openai-docs",
          "tool": "search_openai_docs",
          "args": {
            "query": "MCP Streamable HTTP",
            "limit": 1
          },
          "resultPath": "/hits/0/url"
        }
      }
    ]
  }
}
```

### 验收标准

1. **空白启动与持久化。** 空数据目录没有内置连接和台。用一套此前没接过的真实 MCP 发现工具、预览、保存。预览前后列表不变，错误草稿不覆盖原配置。同一数据目录和端口重启后，原地址可继续用。结束 Agent 后从独立网页读数据、执行一次获准的真实写入并核对源系统。
2. **动作和降级。** 复现写入已成功、后续读回失败，以及调用结果待确认。页面和 Agent 都能看到写入状态。独立网页「问 Agent」保存上下文和请求，在另一端用 `get_workbench_context` 读回，办完后更新状态。
3. **宿主消息。** 保持运行器在线，给 Codex 设置 Streamable HTTP MCP 地址 `http://127.0.0.1:4321/mcp`，按宿主提示保存并重启。确认当前对话能调用 `open_workbench`。点开最新内嵌界面，从里面发一句只在工作台里写过的话。消息应进同一条对话。支持上下文分离时，正文只含这句话，Agent 另收到两项引用并能反查原面板和请求。复验时选至少一行。普通浏览器链接走待处理路径。其他宿主分别记录自动发送、填入待确认或不支持。
4. **网页入口。** 首页只列入口，工作台在自己的路由展示数据，旧的 `/?board=<id>` 跳到新地址。验证首页和某张工作台可分别安装。停止服务时显示停机提示，恢复后「重试」返回原页。

原型最近的 `npm test` 三项通过，覆盖空白启动、CLI 和连接、草稿与持久化、动作写入反馈。接手者可在自己的实现中重建这些自动测试。跨宿主和真实业务写入仍用实地验收确认。

## 9. 已知空缺与继续验证的入口

- **通用表单是明确的覆盖缺口。** 当前能处理静态参数、结果转换和依赖某行的动作。如果目标是用户输入条件查询、创建记录或独立触发一个操作，先拿一套真实 MCP 复现，再评估让预置表单的输入进入脚本。无需为这套 MCP 写专用页面。
- **连接与安装还可以少一层手工操作。** 目前可从源码运行，有 CLI 和 Skill，注册 MCP 与加载 Skill 仍需要宿主侧配置。还没有统一的跨宿主安装、自动启动和完整配置导入机制。先区分是配置可读、用户授权不可转移，还是当前对话没有加载工具。
- **认证和宿主覆盖仍需逐项验。** OAuth 要补真实授权、业务读写、重启后访问与续期的同链路验收。其他宿主的直发和上下文行为要实测。PWA、宿主内置浏览器、对话内嵌界面要分别测试。
- **已有性能线索，尚未优化。** 早期 Git 测试的一次点击加刷新曾看到七次工具调用和七次目录查询。当前可复用连接，但 `resolve` 仍会查工具目录，页面写入确认后会刷新。讨论过按连接缓存工具目录或仅刷新受影响面板，尚未落地。新的工作前先量相关场景，避免为推测性问题增加复杂度。
- **构建指引的加载。** 原型把完整流程放在单独的 Skill 文本里，MCP 初始化没有下发这份指引。复现时用本文的「可交给宿主的构建指引」准备 Skill。Agent 从已保存请求读取提交时的选区。

上述空缺是历史讨论和目前的可验证边界，并非已排期的任务。先以用户本轮目标决定范围。继续做产品时，优先让一个真实、此前未适配的场景从接入走到网页写回，坚持小步验证。用直接的中文说明谁配置、谁授权、谁执行以及实际测到哪一步。

## Suggested skills

- `mcp2bench`。如果宿主已装这个 Skill，可用 Skill 工具加载。只有 IDEA.md 时，直接用本文的「可交给宿主的构建指引」。
- `mattpocock-skills:diagnosing-bugs`。处理连接失败、宿主未呈现界面或动作行为异常时，先复现具体一段。
- `mattpocock-skills:codebase-design`。确实要调整运行器、外部连接和宿主桥接的接口时使用。
- `openai-docs`。查 Codex 桌面或内置浏览器当前的安装、MCP Apps 和上下文行为时使用。其他宿主以其官方资料和实测为准。
