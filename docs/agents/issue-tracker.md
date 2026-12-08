# Issue 跟踪

Issue 和规格都放在 `Straytime/mcp2bench` 的 GitHub Issues，通过 `gh` 操作。发布时显式指定 `--repo Straytime/mcp2bench`。

## 常用操作

- 发布规格或任务用 `gh issue create --title "..." --body-file <file>`。
- 读取工单用 `gh issue view <number> --json number,title,body,labels,comments`。搜索或列出工单用 `gh issue list`，按需加 `--state` 和 `--label`。
- 创建子 Issue 时加 `--parent <number>`。关联已有的子 Issue 用 `gh issue edit <parent> --add-sub-issue <child>`。
- 用 GitHub 的 Issue 依赖记录阻塞关系。创建时加 `--blocked-by <number>`，更新时用 `gh issue edit <child> --add-blocked-by <blocker>`。所有阻塞项关闭后，任务即可开始。
- 用 `gh issue comment <number> --body-file <file>` 留言。用 `gh issue edit <number> --add-label <label>` 或 `--remove-label <label>` 管理标签。
- 关闭 Issue 前先留言说明原因，再执行 `gh issue close <number>`。

## Pull requests as a triage surface

**PRs as a request surface: no.**

如果启用了此选项，用 `gh pr list` 查找外部 PR，结合 `gh pr view`、`gh pr view --comments` 和 `gh pr diff` 读取详情，再按同一套标签和状态处理。

## Wayfinder

- 用带 `wayfinder:map` 标签的 Issue 记录笔记、已有决定和待澄清问题。
- 工单建为地图的子 Issue，按类型使用 `wayfinder:research`、`wayfinder:prototype`、`wayfinder:grilling` 或 `wayfinder:task` 标签，并记录 Issue 依赖。
- 按地图顺序找出第一个仍开放、无人认领且已解除阻塞的子 Issue。认领时用 `gh issue edit <number> --add-assignee @me`。
- 完成后留言并关闭子 Issue，再把结论及链接写入地图的已有决定。
