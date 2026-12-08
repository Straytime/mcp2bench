# MCP2bench

[Read in Simplified Chinese](README.zh-CN.md)

MCP2bench turns MCP tools into local workbenches you can open and use in a browser. Describe a workflow to an agent, preview a table with live data, and save it at a reusable address. Once saved, the workbench can read current data and run row actions as long as the runner is online.

## Start the runner

Use Node.js 22 or later. Install dependencies and start the runner from the project directory.

```sh
npm ci
npm start
```

[Open the local homepage](http://127.0.0.1:4321/) to see saved workbenches. The list starts empty.

## Connect an agent

The agent connects to MCP2bench at `http://127.0.0.1:4321/mcp` over Streamable HTTP. The runner uses its own connections to call external MCP tools.

### Cursor

Open the local project you want to use for the agent chat. Add the `mcp2bench` entry under `mcpServers` in its `.cursor/mcp.json`. In **Customize**, select **MCPs** and enable the project server.

```json
{
  "mcpServers": {
    "mcp2bench": { "url": "http://127.0.0.1:4321/mcp" }
  }
}
```

### Codex

Register the runner, then reload the MCP configuration or open a new chat.

```sh
codex mcp add mcp2bench --url http://127.0.0.1:4321/mcp
```

The agent uses `list_source_tools` to find the runner's connected tools and `preview_source_tool` to inspect live results. It then calls `preview_workbench_draft` and `save_workbench`. Approve the save if the agent host prompts you. The saved address opens directly in a browser. Use `list_workbenches` to find it again.

## Try a read-only workbench

Add the public OpenAI Docs MCP to `sources.local.json` in the runner's project directory. Keep any existing entries and restart the runner after changing its source configuration.

```json
{
  "openai-docs": { "url": "https://developers.openai.com/mcp" }
}
```

Give your agent a task that uses the public docs source.

> Build a workbench with MCP2bench that shows three OpenAI documentation results for MCP Streamable HTTP. Show the title and source link for each result. Preview the table, save it, and give me the address.

The public docs connection requires no token. The tool is `search_openai_docs`, the results array is at `/hits`, and each title and URL are at `/hierarchy/lvl1` and `/url`.

## Build a GitHub release triage workbench

Create a GitHub token with Actions read access to the source repositories and Issues write access to the destination repository. Set it as `GITHUB_MCP_TOKEN` in the environment that starts the runner. [GitHub token settings](https://github.com/settings/personal-access-tokens)

Add the following connection to `sources.local.json` and restart the runner. Keep the environment variable reference in the file. The `write` list enables `issue_write` for saved workbench actions.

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

Ask your agent to find `actions_list` and `issue_write` through `list_source_tools`. The runner identifies missing environment variables and reports authorization errors by source. Use the optional `read` list for tools you have verified are read-only when the source omits a read-only annotation. [GitHub MCP Server](https://github.com/github/github-mcp-server)

Use a repository you are authorized to write to in place of `YOUR-OWNER/YOUR-REPO` in the prompt.

> Build a release triage workbench with MCP2bench. Combine the latest 20 failed builds each from `openai/codex` and `microsoft/vscode`. Show the repository, branch, and build link, and add repository and branch filters. Give each row an action that creates an issue in `YOUR-OWNER/YOUR-REPO` with its build link in the body. Preview the workbench, save it, and give me the address.

<details>
<summary>Show an example workbench definition</summary>

```json
{
  "workbench": {
    "id": "release-triage",
    "title": "Release triage",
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
      { "label": "Repository", "path": "/repository" },
      { "label": "Branch", "path": "/head_branch" },
      { "label": "Build run", "path": "/html_url", "type": "link" }
    ],
    "filters": [
      { "id": "repository", "label": "Repository", "path": "/repository" },
      { "id": "branch", "label": "Branch", "path": "/head_branch" }
    ],
    "actions": [
      {
        "id": "create-issue",
        "label": "Create triage issue",
        "source": "github",
        "tool": "issue_write",
        "args": {
          "method": "create",
          "owner": "YOUR-OWNER",
          "repo": "YOUR-REPO",
          "title": "Investigate failed build"
        },
        "rowArgs": { "body": "/html_url" },
        "resultUrlPath": "/url"
      }
    ]
  }
}
```

`queries` combines results in order. Use `query` for a single tool call. `rowFields` supplies values that the source omits, such as the repository name. The example uses `workflow_runs_filter.status: "failure"` with the GitHub MCP. To query completed runs and filter them in the runner, use `status: "completed"` with `where: { "path": "/conclusion", "equals": "failure" }`.

Use JSON Pointer paths to extract arrays and fields. The runner uses the entire tool result when `resultPath` is omitted. Filters use text fields from current rows. Action `args` are fixed values, and `rowArgs` maps values from the selected row. Use a stable, unique `rowKey` across all results, such as the build URL.

</details>

## Use a saved workbench

### Ask about a row in Cursor

In a local Cursor Agent conversation, ask MCP2bench to open a saved workbench with `open_workbench`. For the GitHub example, use `release-triage` as the workbench ID. Filter by repository or branch, select one build, enter “What step failed?”, and send it to the agent. The workbench adds the selected build reference and sends the question to the same conversation. The agent can use the configured GitHub MCP read tools to look up the failed jobs and steps. Asking about a row requires a stable `rowKey` in the saved definition.

### Open the standalone page

Open the saved address directly in a browser. In the GitHub example, filter by repository or branch, select a failed run, and choose **Create triage issue**. Open the result link on GitHub and verify that the issue body contains the selected build URL. If the result is uncertain, check GitHub before retrying.

Reuse the same data directory, source configuration, and port after a restart. The same address opens the saved workbench and reads current data from its sources.

## Local settings

| Variable | Purpose |
| --- | --- |
| `WORKBENCH_DATA_DIR` | Stores workbench definitions. Defaults to `.workbench/`. |
| `WORKBENCH_PORT` | Sets the local HTTP and MCP port. Defaults to `4321`. |
| `WORKBENCH_SOURCES` | Selects the source configuration file. Defaults to `sources.local.json`. |

## Verification

`npm test` checks preview, saving, filtering, row actions, and reopening after a restart through the public MCP and web interfaces. It also verifies that the embedded workbench sends the selected record and keeps the question and selection available if sending fails.

Run `node --test test/openai-docs.live.js` to check the public OpenAI Docs MCP over the network. For desktop acceptance, use a local Cursor workspace to save a workbench and verify its live data at the standalone URL. For GitHub write-back acceptance, use an authorized test repository and check the resulting issue on GitHub. Restart the runner and use the same workbench address to repeat the check on another build.
