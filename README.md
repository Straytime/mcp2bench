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
3. On that page, allow writes only for tools the workbench needs. When a tool lacks a read-only annotation, enable it for queries only if you have verified it is read-only. Return to the same chat and tell the Agent the source is ready.

Saved workbenches use the confirmed Cursor connector and account while the runner is online. You can close the Cursor chat. If the service was configured only on the desktop or the Dashboard connector is unavailable, use the direct MCP steps below on the same connection page.

### Codex

Register the runner, then reload the MCP configuration or open a new chat.

```sh
codex mcp add mcp2bench --url http://127.0.0.1:4321/mcp
```

To send questions from a workbench, keep the original Codex conversation open. Start the runner with a compatible `codex` executable on its `PATH` under the same local account and Codex environment. Run `codex queue --help` there to check support for `--thread` and `--message`. No additional agent process is needed.

The agent uses `list_source_tools` to find the runner's connected tools and `preview_source_tool` to inspect live results. It then calls `preview_workbench_draft` and `save_workbench`. Approve the save if the agent host prompts you. The saved address opens directly in a browser. Use `list_workbenches` to find it again.

Use the `source` from `list_source_tools` in queries, custom calls, on-demand reads and row actions. Connections made through the local page use their saved source reference. HTTP MCPs set up in `sources.local.json` use the configured name, such as `"openai-docs"`. Copilot sources use an opaque reference with `adapter` and `id` tied to the selected connection and account.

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

For a workbench that accepts new searches each time, use the same connection and ask the agent for an interactive view.

> Build a reusable OpenAI Docs search workbench with MCP2bench. Let me type a query, open a result on the same page and quote a passage in a question. Start with `searchExample` from `get_workbench_design`. Preview it, save it and share its address.

Search for `MCP Streamable HTTP`, open a chapter and select a passage. Click the quote button to review the excerpt, title, URL and submitted query below. Add an optional question and send or copy when ready. Try `Structured Outputs` next. Reopening the saved URL gives you an empty search box.

## Add a custom view or an input

Start with built-in columns, filters and row actions. For a chart, form or different layout, ask the agent to call `get_workbench_design`. It returns [DESIGN.md](DESIGN.md), the shared CSS, a chart `example`, an interactive `searchExample`, an `actionExample` for adding a note to a row and a standalone `callExample`.

For new custom scripts, use `calls` and `await bench.call(id, inputs)`. A standalone form needs only `id`, `title`, `custom` and `calls`. Give each call a unique `id`, a `source`, a `tool` and `access` of `"read"` or `"write"`. Put constants in `args` and list dynamic argument names in `inputArgs`. Pass an object with exactly those keys in `inputs`. Keep the JSON types of values from the draft, a selected record, a calculation or an earlier result. Preview and save validate the declarations without running the script.

After a user interaction, the script can read data or request a write. The outer page asks for confirmation of each write. The script receives a structured value, parsed JSON or plain text on the same page. Use `bench.call(id, inputs, { raw: true })` to get all content blocks as well as any structured result. If the tool reports `isError: true`, a raw call rejects with `error.code === 'failed'`. Check `error.result` for partial results before retrying.

Existing `reads` and `bench.read` still support text inputs for read-only tools. The search example uses `bench.quote(text, { title, url, query })` to add an excerpt to the question draft.

1. With `query` or `queries`, use a stable `rowKey`. Keep `columns` alongside `custom` or omit them for a full custom view. Use `bench.subscribe` to render filtered rows and `bench.select(key)` to select one.
2. For a row action, choose an authorized tool from `list_source_tools`. Bind fixed arguments in `args` and record fields in `rowArgs`. For a text field, declare `inputArgs: ["note"]` and call `bench.requestAction("add-note", { note: textarea.value })` using the action ID and field name from the example. The standalone page asks you to confirm the target and arguments before submission. This also applies to table row buttons when the workbench includes a custom view.
3. For edits, start with `get_workbench`. Call `preview_workbench_draft` and then `save_workbench` with the original ID to keep the address. Open it in a browser to test the script.

## Create a GitHub issue and add a comment

Use an authorized private test repository. Set `GITHUB_MCP_TOKEN` in the runner environment to a token with Issues read and write access there. Add the connection below to `sources.local.json` and restart the runner. If you already use the release triage configuration, just add `add_issue_comment` to its `write` list. [GitHub token settings](https://github.com/settings/personal-access-tokens)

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

Replace `YOUR-OWNER/YOUR-REPO` in this prompt with the test repository.

> In MCP2bench, use `list_source_tools` to verify that `github` can write with `issue_write` and `add_issue_comment` and read with `issue_read`. Use `callExample` from `get_workbench_design`. Set the owner and repo in every call to `YOUR-OWNER/YOUR-REPO`. Preview and save the blank form and share its address. Leave submissions to me.

Type a title, body and optional comment. You can edit, preview and clear the draft locally. Choose **核对并创建** (review and create). If you included a comment, the form takes the new issue number from the receipt or its URL and asks you to review the comment separately. The page reads back the title, body and comment count. Choose **新建另一条** (new issue) for a blank form. Reopening the address also starts with a blank draft.

Cancellation keeps the draft. If the comment is rejected, edit it and choose **核对评论** (review comment) to retry only that step. If the write receipt or issue number is missing, check GitHub before trying again. See [Verification](#verification) for the source checks.

## Build a GitHub release triage workbench

Create a GitHub token with Actions read access to the source repositories and Issues write access to the destination repository. Set it as `GITHUB_MCP_TOKEN` in the environment that starts the runner. [GitHub token settings](https://github.com/settings/personal-access-tokens)

Add the following connection to `sources.local.json` and restart the runner. Keep the environment variable reference in the file. The `write` list enables `issue_write` for saved workbench actions. If you already configured the form above, change its `X-MCP-Toolsets` to `actions,issues` and keep the existing `write` list.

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

Ask the agent to call `open_workbench` with the saved ID, such as `release-triage`. Open the returned link in the host’s built-in browser or your local browser. Bookmark the address shown after the page loads. That address and the links from `list_workbenches` open the workbench without a recipient.

When Codex supplies a conversation ID, `save_workbench` and `open_workbench` also return a temporary `collaborationUrl`. Use this link to send to that conversation. It lasts eight hours or until the runner restarts. Filters keep the current destination. To switch conversations or renew the link, ask Codex to open the workbench in the conversation you want.

When a table and a custom view share a page, selecting a record in either view updates both. Filtering out the selected record clears the selection.

In the release triage example, filter by repository or branch, select a failed run, and choose **Create triage issue**. Open the result link on GitHub and verify that the issue body contains the selected build URL. If the result is uncertain, check GitHub before retrying.

Reuse the same data directory, source configuration, and port after a restart. The same address opens the saved workbench and reads current data from its sources.

The workbench controls are labelled in Chinese. Type a question at the bottom of the page. Check the last six characters of the Codex conversation ID before choosing **Send to Codex**. Only this button invokes `codex queue`. Acceptance means the command succeeded. Check the original conversation for receipt and a reply.

If the destination is missing or outdated, choose **Copy question** and paste the workbench ID and original text into your chosen conversation. If the browser blocks clipboard access, copy the selected text manually. Failed or uncertain sends keep the draft. Check the original conversation before retrying. The runner never retries automatically.

To share a selection with or without a note, use the controls next to the question field.

- **Pick element** highlights a cell, row, column heading, link, filter or entire custom view. To include a record from a custom view, select it before entering this mode. The selection keeps the record and filters from that moment.
- **Crop area** previews only the pixels inside the rectangle. Use point selection for isolated custom views.

Pick again to replace the selection, use **Clear selection** to remove it or press **Esc** to resume browsing with the draft intact. Review the preview before sending or copying. Both include a temporary reference. An agent connected to the same runner can use `read_workbench_selection` to retrieve the selected context or original PNG. References expire after ten minutes or on runner restart.

## Local settings

| Variable | Purpose |
| --- | --- |
| `WORKBENCH_DATA_DIR` | Stores workbench definitions and saved connections. Defaults to `.workbench/`. |
| `WORKBENCH_PORT` | Sets the local HTTP and MCP port. Defaults to `4321`. |
| `WORKBENCH_SOURCES` | Selects the source configuration file. Defaults to `sources.local.json`. |

## Verification

[GitHub Actions](.github/workflows/ci.yml) runs `npm ci` and `npm test` on Ubuntu with Node.js 24 for pull requests and pushes to `main`. Run `npm test` locally for quick feedback. Run the live MCP and desktop checks below separately.

`npm test` checks preview, saving, filtering, interactive reads, error recovery, shared selection, copying excerpts and questions, action validation and reopening after a restart. It uses local MCP sources and jsdom. The call tests simulate separate confirmations, cancellation, a rejected comment, a lost receipt and a failed read without writing to GitHub. A temporary test executable records Codex command arguments. To verify receipt, open the same workbench from two Codex conversations. After each turn ends, send different questions from the two browser pages and check each reply in the original conversation.

In a local Cursor workspace, ask the Agent to build a table, then add a custom view using `get_workbench_design`. Open the standalone URL, select a row from each view and filter it out. Check that both selections clear. Repeat with a full custom view. For a text action, cancel first and verify no change. Confirm once on an authorized test record and check the exact text at the source.

Run `node --test test/openai-docs.live.js` to check the fixed table and interactive view against the public OpenAI Docs MCP. The test uses jsdom and a simulated clipboard. For desktop acceptance, have the agent build the interactive example in a local Cursor workspace. Open its standalone link in a browser, drag to select text and copy the question. Paste it into a chat connected to the same runner. Ask the agent to call `read_workbench_selection` and compare the text, source and submitted query with the preview. Reopen the address and search again.

For a live [GitHub form](#create-a-github-issue-and-add-a-comment) check, ask the Agent in a local Cursor workspace to build the example. Use an authorized private test repository.

1. Open the standalone URL, enter a unique title, body and comment, then cancel the first review. Check that the draft remains and GitHub has no matching issue.
2. Review the repository and creation arguments, then confirm once. Check that the next review names the same repository and uses the number from the new issue URL as a numeric `issue_number`. Confirm the comment once.
3. Compare the page with GitHub. Check for one matching issue and one matching comment on that issue. Verify the title, body and exact comment text. You can also use `issue_read` with `method` set to `get` and `get_comments` for that number. Reopen the address and verify the counts stay the same.

For release triage, verify the issue on GitHub. Restart the runner and use the same workbench address to repeat the check on another build.
