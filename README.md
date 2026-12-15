# MCP2bench

[Read in Simplified Chinese](README.zh-CN.md)

MCP2bench turns MCP tools into local workbenches you can open and use in a browser. Describe a workflow to an agent, preview live data, and save a table, a custom view or both at a reusable address. Keep the runner online to read current data and run workbench actions. Workbenches that use a GitHub Copilot connection also need the original Copilot session online.

## Start the runner

Use Node.js 22.13 or later. Install dependencies and start the runner from the project directory.

```sh
npm ci
npm start
```

[Open the local homepage](http://127.0.0.1:4321/) to see saved workbenches. The list starts empty.

## Connect an agent

The agent connects to MCP2bench at `http://127.0.0.1:4321/mcp` over Streamable HTTP. The runner can call external MCP tools through a Cursor account, a direct connection, or an online Copilot session.

### Cursor

Open the local project you want to use for the agent chat. Add the `mcp2bench` entry under `mcpServers` in its `.cursor/mcp.json`. In **Customize**, select **MCPs** and enable the project server.

```json
{
  "mcpServers": {
    "mcp2bench": { "url": "http://127.0.0.1:4321/mcp" }
  }
}
```

1. Connect the service under MCP in your Cursor Dashboard. Ask the Agent to use that connector by its exact Dashboard name. The Agent passes it as `cursorConnector` to `request_source_connection`. The Agent can use the name shown in the host when it matches the Dashboard entry. [Cursor Dashboard](https://cursor.com/dashboard)
2. If the runner needs to confirm your Cursor account, open the local connection page shared by the Agent. Choose the option to connect your Cursor account, open the official Cursor sign-in link, and approve the account there. Return to the local page to check the connector and account.
3. On that page, allow writes only for the tools you intend to use as row actions. When a tool lacks a read-only annotation, enable it for queries only if you have verified it is read-only. Return to the same chat and tell the Agent the source is ready.

Saved workbenches use the confirmed Cursor connector and account while the runner is online. You can close the Cursor chat. If the service was configured only on the desktop or the Dashboard connector is unavailable, use the direct MCP steps below on the same connection page.

### Codex

Register the runner, then reload the MCP configuration or open a new chat.

```sh
codex mcp add mcp2bench --url http://127.0.0.1:4321/mcp
```

The agent uses `list_source_tools` to find the runner's connected tools and `preview_source_tool` to inspect live results. It then calls `preview_workbench_draft` and `save_workbench`. Approve the save if the agent host prompts you. The saved address opens directly in a browser. Use `list_workbenches` to find it again.

Use the `source` from `list_source_tools` in queries and actions. Connections made through the local page use their saved source reference. HTTP MCPs set up in `sources.local.json` use the configured name, such as `"openai-docs"`. Copilot sources use an opaque reference with `adapter` and `id` tied to the selected connection and account.

### Connect a remote MCP directly

Give the Agent the service’s Streamable HTTP MCP URL and open the local page returned by `request_source_connection`. When using direct access as a Cursor fallback, enter or correct the endpoint on the existing source page before authorizing it.

Choose the service OAuth option and select the account and workspace on the service’s authorization page. If the service uses a Bearer token or API key, submit it in the local form. Confirm any query or write permissions on that page, then return to the same chat so the Agent can continue with the same source reference. When a saved workbench asks you to reconnect, use its link to reopen that source.

### GitHub Copilot CLI

Reuse the built-in GitHub MCP from a signed-in Copilot CLI session. This path was verified on macOS with Copilot CLI 1.0.123. From the MCP2bench project directory, keep `npm start` running and open a second terminal in the same directory.

```sh
copilot --experimental --add-github-mcp-tool=list_issues \
  --additional-mcp-config='{"mcpServers":{"mcp2bench":{"type":"http","url":"http://127.0.0.1:4321/mcp","tools":["*"]}}}'
```

Approve the project’s `mcp2bench` extension launch in Copilot. Ask Copilot to use its built-in GitHub MCP to build a read-only table of issues from a repository you can access. GitHub authorization stays in Copilot.

Ask Copilot to run `open_workbench` or open the saved URL in a browser. Several Copilot sessions can share a data directory. Each workbench reads live data from its saved session, so keep that session open. If its source is unavailable, run the same Copilot launch command from the project directory with `--resume=SESSION_ID` added, then check the GitHub MCP connection in Copilot. To use a different session or account, preview and save with the new source. If you override `WORKBENCH_DATA_DIR`, set it to the same directory for the runner and Copilot. [Copilot CLI configuration and permissions](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)

After upgrading the runner, resume the original Copilot session to load the updated extension. Existing Copilot workbenches still open at their original URLs and use their original connections. To update a saved definition, use the references for its original connections from `list_source_tools` in the queries and actions, then preview and save with the same workbench ID. Existing direct HTTP workbenches keep their configured connection names.

To allow a saved row action to add GitHub issue comments, start the runner with `WORKBENCH_COPILOT_WRITE=add_issue_comment npm start` and add `--add-github-mcp-tool=add_issue_comment` to the Copilot command above. Keep Copilot in Manual Approval mode to review the selected record and arguments there when you click its button in the standalone browser. Previewing, saving, and opening use live reads. If an action has no receipt, verify the result in GitHub before retrying. [Host MCP verification](docs/host-mcp-probe.md)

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

## Add a custom view or an input

Start with built-in columns, filters and row actions. For a chart, a form or a different layout, ask the agent to call `get_workbench_design`. It returns [DESIGN.md](DESIGN.md), the shared CSS, a read-only `example` and an `actionExample` with a note form.

1. Use a stable `rowKey`. Keep `columns` alongside `custom` or omit them for a full custom view. Use `bench.subscribe` to render filtered rows and `bench.select(key)` to select one.
2. Choose an authorized action from `list_source_tools`. Bind fixed arguments in `args` and record fields in `rowArgs`. For a text field, declare `inputArgs: ["note"]` and call `bench.requestAction("add-note", { note: textarea.value })` using the action ID and field name from the example. The standalone page asks you to confirm the target and arguments before submission. This also applies to table row buttons when the workbench includes a custom view.
3. For edits, start with `get_workbench`. Call `preview_workbench_draft` and then `save_workbench` with the original ID to keep the address. Open it in a browser to test the script.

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

## Configure row action feedback

Add `feedback` to an action to choose what the standalone result page shows. The runner checks rules in order and uses the first whose `when.path` in the tool response exactly equals `when.equals`. Each rule has a `message` and can include a `resultUrlPath` pointing to an HTTP(S) URL in the same response. If that URL is missing or invalid, the message still appears. If no rule matches, the page says the tool replied and the outcome still needs verification. Previewing and saving validate the rule structure without running the action.

For a DBHub feedback review workbench, use a parameterized `UPDATE … RETURNING review_state` that only updates the selected pending record. Add these rules to the action to report either the returned review state or zero updated rows. [DBHub response format](https://github.com/bytebase/dbhub/blob/main/docs/tools/execute-sql.mdx#response-format)

```json
{
  "feedback": [
    { "when": { "path": "/data/statements/0/rows/0/review_state", "equals": "reviewed" }, "message": "Reviewed." },
    { "when": { "path": "/data/statements/0/count", "equals": 0 }, "message": "No records updated." }
  ]
}
```

For a tool that returns `status: "created"` with the new issue address in `url`, use a rule with both a message and a link.

```json
{
  "when": { "path": "/status", "equals": "created" },
  "message": "Issue created.",
  "resultUrlPath": "/url"
}
```

The GitHub release triage example above uses action-level `resultUrlPath: "/url"` to open the newly created issue. Saved workbenches using this link-only format still work at their original address. When an action defines `feedback`, its matching rule controls the result page and its link.

## Use a saved workbench

In a local Cursor Agent conversation, ask the agent to call `open_workbench` with the saved ID, such as `release-triage`. If the chat shows only text, open the standalone link in the reply or copy the URL from the tool result into your browser.

### Send text or annotations in chat

These controls are available when the host supports MCP Apps and displays the workbench in chat. Type a message and use the send-to-agent button to send it to the conversation that opened the workbench.

- Use element selection to choose a cell, row, column header, link, filter, or the entire custom view. Check the selected label and add an optional note before sending.
- Drag over the table to preview a crop. Crops cannot include the isolated custom view. Use element selection to share that view with its current filters. Add an optional note and send the preview, or drag again to change the selection. Cursor's agent reads the image with `read_workbench_crop`. The local runner keeps the confirmed PNG in memory for ten minutes, or until it restarts.

Use the control for exiting annotation mode or press Esc to return to normal browsing. If sending fails, the workbench keeps your note and selection for retry. If the workbench cannot reach the conversation, ask the agent to reopen it by name or standalone URL.

With a stable `rowKey`, select a record in either view and ask a question such as “What step failed?” Both views share filters and selection. If the host blocks the custom view, use the standalone link or copy the address from `open_workbench` into a browser.

When the custom view requests an action, click the review button to take the selected record and draft to the standalone page. The local runner keeps the draft in memory until you open the link, ten minutes pass, or the runner restarts. Only confirming on that page submits the action.

### Open the standalone page

Open the saved address directly in a browser. In the GitHub example, filter by repository or branch, select a failed run, and choose **Create triage issue**. Open the result link on GitHub and verify that the issue body contains the selected build URL. If the result is uncertain, check GitHub before retrying.

Reuse the same data directory, source configuration, and port after a restart. The same address opens the saved workbench and reads current data from its sources.

## Local settings

| Variable | Purpose |
| --- | --- |
| `WORKBENCH_DATA_DIR` | Stores workbench definitions and saved connections. Defaults to `.workbench/`. |
| `WORKBENCH_PORT` | Sets the local HTTP and MCP port. Defaults to `4321`. |
| `WORKBENCH_SOURCES` | Selects the source configuration file. Defaults to `sources.local.json`. |

## Verification

`npm test` checks preview, saving, filtering, shared selection, action validation and reopening after a restart through the public MCP and web interfaces. It also verifies text, element and crop delivery through the embedded workbench, including keeping the draft after a failed send.

In a local Cursor workspace, ask the Agent to build a table, then add a custom view using `get_workbench_design`. Open the standalone URL, select a row from each view and filter it out. Check that both selections clear. Repeat with a full custom view. For a text action, cancel first and verify no change. Confirm once on an authorized test record and check the exact text at the source.

Run `node --test test/openai-docs.live.js` to check the public OpenAI Docs MCP over the network. For desktop acceptance, open a saved workbench in a local Cursor workspace and check live data at the standalone link in the reply. If the host displays the MCP App, send text, a cell with a note, and a crop crossing cells or cutting through part of one in the same conversation. Confirm the agent identifies the exact field and can describe content visible in the preview. For GitHub write-back acceptance, use an authorized test repository and check the resulting issue on GitHub. Restart the runner and use the same workbench address to repeat the check on another build.
