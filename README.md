# MCP2bench

[Read in Simplified Chinese](README.zh-CN.md)

MCP2bench turns MCP tools into local workbenches you can open and use in a browser. Describe a workflow to an agent, preview live data, and save a table, a mix of preset and custom components or a custom view at a reusable address. Keep the runner online to read current data and run workbench actions. Workbenches that use a GitHub Copilot connection also need the original Copilot session online.

## Start the runner

Use Node.js 22.13 or later. Install dependencies and start the runner from the project directory.

```sh
npm ci
npm start
```

[Open the local homepage](http://127.0.0.1:4321/) to reopen a saved workbench by title. If the list is empty, tell your agent what you want to see and do. Try the [read-only example](#try-a-read-only-workbench) after connecting your agent.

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
3. Review the tools already allowed for read-only access. For tools without an annotation, allow queries only if you have verified the tool is read-only. Allow writes only for actions you need. Choose at most one permission per tool, save any changes and return to the same chat to tell the Agent the source is ready.

Saved workbenches use the confirmed Cursor connector and account while the runner is online. You can close the Cursor chat. If the service was configured only on the desktop or the Dashboard connector is unavailable, use the direct MCP steps below on the same connection page.

### Codex

Register the runner, then reload the MCP configuration or open a new chat.

```sh
codex mcp add mcp2bench --url http://127.0.0.1:4321/mcp
```

To send questions from a workbench, keep the original Codex conversation open. Start the runner with a compatible `codex` executable on its `PATH` under the same local account and Codex environment. Run `codex queue --help` there to check support for `--thread` and `--message`. No additional agent process is needed.

The agent uses `list_source_tools` to find the runner's connected tools and `preview_source_tool` to inspect live results. It then calls `preview_workbench_draft` and `save_workbench`. Approve the save if the agent host prompts you. The saved address opens directly in a browser. Use `list_workbenches` to find it again.

Use the `source` from `list_source_tools` in queries, preset and custom calls, on-demand reads and row actions. Connections made through the local page use their saved source reference. HTTP MCPs set up in `sources.local.json` use the configured name, such as `"openai-docs"`. Copilot sources use an opaque reference with `adapter` and `id` tied to the selected connection and account.

### Connect a remote MCP directly

Give the Agent the service’s Streamable HTTP MCP URL and open the local page returned by `request_source_connection`. When using direct access as a Cursor fallback, enter or correct the endpoint on the existing source page before authorizing it.

Choose the service OAuth option and select the account and workspace on the service’s authorization page. If the service uses a Bearer token or API key, submit it in the local form. Check the source and connection method, save any query or write permissions as above, then return to the same chat so the Agent can continue with the same source reference.

Use the reconnect link in a saved workbench to reopen that source. For HTTP 401 check the credential. For HTTP 403 check the account’s access to the service. If a replacement credential fails validation, the original connection remains in place. Review tool permissions again after changing credentials.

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

> Build a reusable OpenAI Docs search workbench with MCP2bench. Let me type a query, open a result on the same page and quote a passage in a question. Use `searchPreset` from `get_workbench_design`. Preview it, save it and share its address.

Search for `MCP Streamable HTTP`, open a chapter and select a passage. Click **Quote selected text** to open a draft. Review the excerpt, title, URL and submitted query. Add an optional question, then [send or copy it](#ask-your-agent). Try `Structured Outputs` next. Reopening the saved URL gives you an empty search box.

## Compose a workbench

The runner provides the homepage, source permissions, title bar, collaboration controls and write confirmation. You and your agent choose the layout, density, charts and actions in the task area, including when each action is available and how to interpret its result.

Presets, custom components and custom views automatically use the shared Jade styles, including when you reopen an existing workbench. Ask the agent for `get_workbench_design` section `design` to read the [design guide](DESIGN.md#design-the-task-area) or `css` to inspect the defaults. If a task needs a different look or you request one, override styles in that component or view’s `css`. Leave the shared controls to the runner.

For a simple table use `columns`, `filters` and row actions. For interactive views ask the agent to call `get_workbench_design` with a `section` from the table. Each result contains a complete definition under the requested name. Pass that object as `workbench` to `preview_workbench_draft` and `save_workbench`. Match each `source` to the reference from `list_source_tools`.

| Section | Saved ID | Try it |
| --- | --- | --- |
| `searchPreset` | `openai-docs` | Search, read a chapter and share an excerpt. |
| `buildPreset` | `github-builds` | [Select a failed build and file an issue](#build-a-github-release-triage-workbench). |
| `trendPreset` | `github-builds` | Add a clickable seven-day UTC chart of failures in the current query sample. |
| `issuePreset` | `github-issue-form` | [Preview an issue and optionally comment](#create-a-github-issue-and-add-a-comment). |
| `markdownPreset` | `github-issue-form` | Preview Markdown locally and submit the original text. |

In a `preset`, combine a list or table with detail, text and status components. Group controls in rows, stacks, grids, splits, tabs or forms. Use `query` or `queries` with a unique `rowKey` for initial records. Use `calls` for tools triggered by searches, selection and buttons. A form can start without records. Preview and save run only fixed queries.

To change where results appear, get the saved definition with `get_workbench`. In `searchPreset` change `preset.children[1].type` from `split` to `stack`. Keep the children, calls and ID, then preview, save and use `open_workbench` to check the same address. Inputs, selections and results are local to the page.

### Add a custom component to a saved layout

Both GitHub variants reuse the original IDs. After saving the two base examples below, try this prompt in a local Cursor workspace.

> Read `github-builds` and `github-issue-form` with `get_workbench`. Request `trendPreset` and `markdownPreset` separately from `get_workbench_design`. Add the chart above my build list and replace only the issue body preview. Keep my IDs, queries, filters, inputs, calls and receipt links. Preview each draft, save it and reopen the same URL. Leave all GitHub writes to me.

In a `preset`, put a component with `type: "custom"`, `html`, `js` and optional `css` inside a split, grid, tab or other layout. Its isolated script shares the workbench styles and observes records, inputs and results with `bench.subscribe`. It can select rows, filter the list, edit inputs and trigger a declared call with `bench.call(id)`. Each write still needs confirmation. See the [component API](DESIGN.md#custom-components-inside-a-preset).

## Add a custom view

Use top-level `custom` for a whole view or alongside `columns`. Omit `preset` in either case. Omit `section` in `get_workbench_design` for the full guide, including the chart `example`, interactive `searchExample`, row note `actionExample` and standalone `callExample`.

For new custom scripts, use `calls` and `await bench.call(id, inputs)`. A standalone form needs only `id`, `title`, `custom` and `calls`. Give each call a unique `id`, a `source`, a `tool` and `access` of `"read"` or `"write"`. Put constants in `args` and list dynamic argument names in `inputArgs`. Pass an object with exactly those keys in `inputs`. Keep the JSON types of values from the draft, a selected record, a calculation or an earlier result. Preview and save validate the declarations without running the script.

After a user interaction, the script can read data or request a write. The outer page asks for confirmation of each write. The script receives a structured value, parsed JSON or plain text on the same page. Use `bench.call(id, inputs, { raw: true })` to get all content blocks as well as any structured result. If the tool reports `isError: true`, a raw call rejects with `error.code === 'failed'`. Check `error.result` for partial results before retrying.

Existing `reads` and `bench.read` still support text inputs for read-only tools. The custom `searchExample` uses `bench.quote(text, { title, url, query })` to add an excerpt to the question draft.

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

> In MCP2bench, use `list_source_tools` to verify that `github` can write with `issue_write` and `add_issue_comment` and read with `issue_read`. Request section `issuePreset` from `get_workbench_design`. Set the destination to `YOUR-OWNER/YOUR-REPO` in every call and the receipt link. Preview and save the blank form and share its address. Leave submissions to me.

Enter a title, body and optional comment. The draft preview updates locally. Click **Review and create issue** and check the destination and arguments. After confirmation the receipt links to the issue. To post the comment, click **Review and add comment** and confirm it separately. The form takes the issue number from the receipt or its URL. Click **Read issue details** to fetch the title, body, link and comment count from GitHub. Reopen the address for a blank draft.

Cancellation keeps the draft. If a comment is rejected, edit and retry just the comment. If the receipt or issue number is missing, check GitHub before trying again. See [Verification](#verification) for the source checks.

## Build a GitHub release triage workbench

Create a GitHub token with Actions read access to the source repositories and Issues read and write access to the destination repository. Set it as `GITHUB_MCP_TOKEN` in the environment that starts the runner. [GitHub token settings](https://github.com/settings/personal-access-tokens)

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

Ask your agent to find `actions_list`, `issue_read` and `issue_write` through `list_source_tools`. The runner identifies missing environment variables and reports authorization errors by source. Use the optional `read` list for tools you have verified are read-only when the source omits a read-only annotation. [GitHub MCP Server](https://github.com/github/github-mcp-server)

Use a repository you are authorized to write to in place of `YOUR-OWNER/YOUR-REPO` in the prompt.

> Use `get_workbench_design` section `buildPreset` in MCP2bench. Keep the `openai/codex` workflow query. Set all issue calls and the receipt link to `YOUR-OWNER/YOUR-REPO`. Preview, save and share the address. Leave the write to me.

Filter by branch or event, select a failed run and check the source link. Choose **Review and create issue**. The title comes from `display_title` and the body contains the selected run’s `html_url`. Verify the destination and both fields before confirming. Follow the receipt link or click **Read issue details** to read back the issue.

The preset requests the last 30 completed `blocking-ci.yml` runs and keeps failures. If there are none, choose a workflow with a recent failure and update `resource_id` in the query.

<details>
<summary>Alternative table with row actions across two repositories</summary>

> Show failures among the last 20 completed runs each from `openai/codex` and `microsoft/vscode`. Include repository and branch filters. Give each row an action to create an issue in `YOUR-OWNER/YOUR-REPO` with the build link in the body. Preview, save and share the address.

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

`queries` combines results in order. Use `query` for a single tool call. `rowFields` supplies values that the source omits, such as the repository name. GitHub MCP uses `workflow_runs_filter.status: "completed"` for the run state. The runner then checks `/conclusion` for `"failure"`. Each repository can contribute zero to 20 rows.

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

The two-repository table above uses action-level `resultUrlPath: "/url"` to open the newly created issue. Saved workbenches using this link-only format still work at their original address. When an action defines `feedback`, its matching rule controls the result page and its link.

## Use a saved workbench

Ask the agent to call `open_workbench` with the saved ID, such as `github-builds` for the build preset or `release-triage` for the two-repository table. Open the returned link in the host’s built-in browser or your local browser. Bookmark the address shown after the page loads. That address and the links from `list_workbenches` open the workbench without a recipient.

When Codex supplies a conversation ID, `save_workbench` and `open_workbench` also return a temporary `collaborationUrl`. Use this link to send to that conversation. It lasts eight hours or until the runner restarts. Filters keep the current destination. To switch conversations or renew the link, ask Codex to open the workbench in the conversation you want.

When a table and a custom view share a page, selecting a record in either view updates both. Filtering out the selected record clears the selection.

In the two-repository table, filter by repository or branch, select a failed run, and choose **Create triage issue**. Open the result link on GitHub and verify that the issue body contains the selected build URL. If the result is uncertain, check GitHub before retrying.

Reuse the same data directory, source configuration, and port after a restart. The same address opens the saved workbench and reads current data from its sources.

### Ask your agent

The controls are labelled in Chinese. Every workbench, including a full custom view, has a home link and title on the left and **Annotate** and **Ask Agent** on the right. Selecting records or filtering won’t open the question field. Choose **Ask Agent** to type a question. Use the same button to collapse and reopen the draft on this page without losing text or a selection.

| To share | What to do |
| --- | --- |
| An element | Choose **Annotate** and click a cell, heading, link, filter, button or component. Clicking a chart bar in a custom component picks it without applying the filter. Use **Whole row** in a plain table or the row selector beside a custom view. |
| A region | In **Annotate**, drag across the content and release to preview only the outlined rectangle as a PNG. It can span custom and preset components. A top-level custom view cannot be cropped. Click the whole view instead. To include a record, select it before annotating. |
| An excerpt | Outside annotation mode, select text within one preset or custom component and choose **Quote selected text**. The draft includes the exact text and any configured source details. The full custom search example has its own **Quote selected passage** button. |

While annotating, content controls are inactive. Use **Tab** to focus a target and **Enter** or **Space** to pick it. On a table’s row selectors, **Up** and **Down** annotate adjacent rows without changing the active record.

Each selection opens a preview with room for an optional note. Click or drag again while annotating to replace the selection. **Clear selection** keeps the note. **Esc** or **Exit annotation** restores browsing with the draft intact. A failed crop keeps the previous selection. An annotated record retains its original filters even if you change them later.

Review the draft, then choose how to hand it over. You can submit text alone, a selection alone or both.

- **Copy question** keeps the draft. Paste the message into your chosen chat. If clipboard access is blocked, copy the highlighted message manually. This is the only option when the destination is missing or the collaboration link has expired.
- **Send to Codex** invokes `codex queue`. Check the last six characters of the conversation ID first. Acceptance clears the draft and means the command succeeded. Verify receipt and a reply in the original conversation. Failed or uncertain sends keep the draft. Check that conversation before retrying or copying. The runner never retries automatically.

If you included a selection, the message contains a temporary reference. An agent connected to the same runner can use `read_workbench_selection` to retrieve the selected context or original PNG. References expire after ten minutes or on runner restart.

## Local settings

| Variable | Purpose |
| --- | --- |
| `WORKBENCH_DATA_DIR` | Stores workbench definitions and saved connections. Defaults to `.workbench/`. |
| `WORKBENCH_PORT` | Sets the local HTTP and MCP port. Defaults to `4321`. |
| `WORKBENCH_SOURCES` | Selects the source configuration file. Defaults to `sources.local.json`. |

## Verification

[GitHub Actions](.github/workflows/ci.yml) runs `npm ci` and `npm test` on Ubuntu with Node.js 24 for pull requests and pushes to `main`. Run `npm test` locally for quick feedback. Run the live MCP and desktop checks below separately.

`npm test` checks preview, saving, filtering, interactive reads, error recovery, shared selection, copying excerpts and questions, action validation and reopening after a restart. It uses local MCP sources and jsdom. The call tests simulate separate confirmations, cancellation, a rejected comment, a lost receipt and a failed read without writing to GitHub. A temporary test executable records Codex command arguments. To verify receipt, open the same workbench from two Codex conversations. After each turn ends, send different questions from the two browser pages and check each reply in the original conversation.

Run `node --test test/openai-docs.live.js` to check the fixed table, search preset and custom search against the public OpenAI Docs MCP with jsdom and a simulated clipboard.

### Read-only browser checks

Use a local Cursor workspace and open the standalone pages in Chrome at wide and narrow widths. Use a test source for authorization checks. The [public Docs example](#try-a-read-only-workbench) needs no credentials or writes.

1. Check the empty homepage on a fresh runner. On the test source’s connection page, verify the source, method, account when shown, read-only tools and separate query and write choices. Check the recovery message after denied access.
2. Ask the Agent to use `get_workbench_design` to preview, save and reopen `searchPreset` and `searchExample`. Follow the title bar’s home link and reopen each by title. Check that searching and opening a chapter leave the draft closed. Type a question, collapse it and reopen it.
3. In the preset, quote a passage. In **Annotate**, click another result without switching chapters, then drag to capture a few lines. Before replacing each selection, copy the message into a chat on the same runner and call `read_workbench_selection`. Compare the excerpt, title, URL and submitted query with the original, the clicked result with the list and the PNG with the preview. Press **Esc** and check the draft. Change only the preset layout, save and search again at the same address.
4. Add a custom view to a table. Select a row from each view and filter it out. Check that both selections clear. Repeat without the table. Verify that a crop touching a top-level custom view keeps the draft and explains how to pick the view instead.

### Optional GitHub checks

In Cursor, preview, save and reopen `buildPreset` and `issuePreset`. Check each standalone page at wide and narrow widths. For a text action, cancel the review and verify no change.

For the [custom component check](#add-a-custom-component-to-a-saved-layout), use the Cursor prompt above. Compare the saved IDs, queries, filters, row keys and calls before and after. In Chrome, check both original URLs at wide and narrow widths. In **Annotate**, pick a bar without changing the filter and crop across the chart and list. Exit annotation before quoting preview text. Copy the references and verify each with `read_workbench_selection`.

Use an authorized private test repository. Limit this check to two issues and no comments.

1. In `trendPreset` filter by branch and event. Switch days, clear the date and check that the list, selected bar and details agree. Select a failed run. Cancel the first review and verify no write. Check the destination, title and source URL before confirming once.
2. In `markdownPreset` enter a unique title and multiline Markdown. Leave the comment empty. Cancel the first review and verify the draft remains and no issue was created. Check the original text before confirming once.
3. Read back each issue and compare its number, title and body with GitHub. Verify the build URL and exact Markdown, including line breaks. Restart the runner, reopen both addresses and confirm the counts are unchanged.
