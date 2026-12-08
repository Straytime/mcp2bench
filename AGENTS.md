# MCP2bench

## 运行与验收

- 启动、MCP 接入和场景复现见 [README](README.md) 或 [中文版 README](README.zh-CN.md)。
- 改动运行器、工作台或网页交互后运行 `npm test`。验证真实 MCP 时，按 [验收说明](README.md#verification) 补做对应的联网检查。
- 桌面端验收使用 Cursor 的本地工作区。用 Agent 搭台，再从独立网页核对真实数据和动作结果。GitHub 写回使用已授权的测试仓库。

## Agent skills

### Issue tracker

在 GitHub 查阅或发布 Issue 和规格，见 [Issue 跟踪约定](docs/agents/issue-tracker.md)。

使用 `to-tickets` 拆分本项目规格时，直接发布子工单并设置阻塞关系。

### Triage labels

为 Issue 分诊时，按 [分诊标签](docs/agents/triage-labels.md) 选择状态。

### Domain docs

探索代码、讨论术语或评估架构决策前，按 [领域文档](docs/agents/domain.md) 的单一领域布局查阅相关资料。
