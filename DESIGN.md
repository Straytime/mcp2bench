# MCP2bench

For a simple table, try `columns`, `filters` and row actions first. Use
`preset` to compose interactive views. For a chart or live preview, add
a custom component inside the preset. Use top-level `custom` for a whole
view or a companion to a table.

Use `list_source_tools` to check permissions and `preview_source_tool` to
inspect real read results before mapping fields. Request one complete
workbench with `get_workbench_design({ "section": "searchPreset" })`.
Omit `section` for all examples, this guide (`design`) and shared `css`.

| Section | Starting point |
| --- | --- |
| `searchPreset` | Search `openai-docs`, read a selected chapter and quote its text. |
| `buildPreset` | Filter failed builds, review a run, create an Issue with its URL and read back the Issue. |
| `trendPreset` | Add a clickable seven-day UTC chart to `buildPreset`. Counts cover only the filtered query sample. |
| `issuePreset` | Preview a blank Issue form locally, create, optionally comment and read back. |
| `markdownPreset` | Replace the body preview in `issuePreset` with local Markdown rendering. Submit the original text. |

Copy the named object into `workbench`. Match every `source` to the listed
reference. In GitHub presets replace `YOUR-OWNER` and `YOUR-REPO`
throughout, including `receipt.linkPrefix`. The build query reads a separate
repository. It selects failures among the last 30 completed runs of
`blocking-ci.yml` in `openai/codex`. An empty list is possible.

For edits start with `get_workbench({ id })`. Each GitHub variant reuses its
original ID. Copy only the change inside `preset` to keep the saved query,
filters, row key, calls and receipt links. In `trendPreset` the first child
of the stack is the chart. Place it above the saved layout. In
`markdownPreset` replace just the text preview bound to `body`, keeping
the input itself.

`preview_workbench_draft` and `save_workbench` validate declarations and
run fixed queries. They skip scripts and on-demand calls.
Save under the same ID to keep the address.
Check the saved page via `open_workbench`. Reopening resets inputs,
selection and call results. It never replays writes.

## Design the task area

The runner provides Home, the workbench title, **标注** (Annotate) and
**问 Agent** (Ask Agent), even above a full custom view. Leave those
controls to the runner. It also renders declared filters, the clear-selection
control, source permissions and write confirmation. Selecting a record
updates the task. Asking a question or annotating opens a separate draft.

Choose the layout, density, visualizations and interactions that suit the
task. Decide where actions belong, when they are available and what a
result means. For example, a table helps compare runs across branches.
A list beside details suits reading one run at a time. Both can use the
same records and actions.

### Jade defaults (青瓷)

Presets, custom components and both kinds of top-level custom view load
the same styles automatically. Request `get_workbench_design({ "section": "css" })`
to inspect them. Existing definitions pick up the defaults on reopen.

- Use dark `--ink` on near-white `--surface`, `--muted` for secondary text
  and deep green `--accent` for actions. Use `--selected` with a visible mark
  or label for the current choice. Reserve `--subtle` and `--line` for
  grouping or separating information.
- The brand and main title use the serif `--font-title`. Inherit the
  sans-serif `--font-body` for text, data and controls. Use `h2` for
  sections, `.muted` for supporting text and `--radius` for control corners.
  Prefer weight and spacing to extra borders. Allow one `--space` (8px)
  between related controls and two or three between groups.
- Use labelled native controls, `.primary` on the main button and
  `disabled` when unavailable. Preserve visible keyboard focus when data
  changes. Use `aria-pressed` on selectable buttons. Explain empty results
  and give a next step. Use `role="status"` for updates and `role="alert"`
  for errors. Pair `--success`, `--warning` or `--danger` with explicit text.

### Reuse in custom HTML

| Need | Shared class |
| --- | --- |
| Controls or sections | `.bench-row` wraps, `.bench-stack` stacks and `.bench-grid` fits equal columns to the available width. |
| Two related areas | `.bench-split` gives the second child more space and stacks both in a narrow container. |
| Form fields | Use `.bench-form` on a fieldset with a label around each control. |
| Selectable records | Put buttons with `strong` and optional `small` text inside `.bench-list`. Wrap wide tables in `.table-scroll` to scroll locally. |
| Record details | Apply `.bench-detail` to a `dl`, `.bench-text` to preserve line breaks and `.bench-status` to a short status. |

When the task needs a different treatment or the user requests one,
put overrides in that component's or view's `css`. It loads after the
defaults in an isolated frame. For example, a dense chart can set
`.plot { --space: 4px }` without changing other components or public
controls. Keep labels readable and check the narrow layout.

## Compose a preset

Supply `id`, `title`, one root `preset` component and a fixed query or
`calls`, or both. Omit top-level `columns`, `actions`, `reads` and `custom`.
Use lowercase IDs with digits and hyphens. Use JSON Pointers for paths,
including `""` for the whole value.

- For initial records use `query` or `queries` with a stable `rowKey` unique
  across all rows. Each query names a `source` and `tool`, optional `args`
  and a `resultPath` to the array if nested. Optional `rowFields` adds
  constants. `where: { path: "/conclusion", equals: "failure" }` keeps
  exact matches. Top-level `filters` take `{ id, label, path }` for text
  fields. Filtering out the selected row clears selection.
- For records loaded on demand, omit fixed queries, filters and `rowKey`.
  Set `from` to a call ID on a list or table, with `path` to the array
  if nested. All lists and tables share one collection and selection.
  Use identical `from`, `path` and `onSelect` across them.

Each component has a `type` and optional `label`. Label all controls.

| Type | Configuration and behavior |
| --- | --- |
| `row`, `stack`, `grid`, `form` | Nest components in `children`. Use a wrapping row, vertical stack, responsive grid or grouped form fields. Editing is local. |
| `split` | Two `children`, stacked on narrow screens. To stack at all widths change only `type` to `stack`. |
| `tabs` | `tabs: [{ label, content }]`, one component per panel. Switching tabs preserves state. |
| `custom` | Embed a custom component with `html`, optional `css` and `js` in any layout. |
| `list`, `table` | `fields: [{ label, path }]`. The first list field is the title. Optional `onSelect` names a read call. |
| `detail` | Show `fields` from the selected record, or set `from` to a call ID. Table and detail fields can add `type: "link"` for HTTP(S) URLs. |
| `text`, `status` | Choose one of a literal string `value`, a `bind` reference, or a `path` into the selection. With `path`, optional `from` reads a call result instead. |
| `input` | Unique `id`, optional `placeholder`, positive `rows` for multiline text and `required: true` to block buttons using a blank value. |
| `select` | Unique `id` and `options: [{ label, value }]`. The selected value retains its JSON scalar type. |
| `search` | Unique `id`, optional `placeholder` and read `call`. Enter or click submits trimmed, nonempty text. |
| `button` | Name a read or write `call`. Use `variant: "secondary"` for supporting actions. |

## Bind controls and results

Each entry in `calls` needs a unique `id`, `source`, `tool` and `access`
(`"read"` or `"write"`). Each tool argument comes from either fixed `args`
or a reference in `inputArgs`, for example `{ issue_number: { receipt: "create" } }`.
Use the same references with `bind` for local previews. Each referenced
call needs a `button`, `search`, `onSelect` or custom component trigger.
An argument cannot reference its own call. Calls expose `structuredContent`
when available, then parsed JSON or plain text, or
`null` if the tool returns no text.

| Reference | Value |
| --- | --- |
| `{ input: "title" }` | Current input, search or select value. |
| `{ selected: "/anchor", fallback: "" }` | Selected field. Optional scalar fallback applies to missing or null values. |
| `{ result: "lookup", path: "/number" }` | Field in a returned value. Add `raw: true` to the call to address `content` and `structuredContent` directly. |
| `{ submitted: "search", name: "query" }` | Dynamic argument captured when the call began, independent of later edits. |
| `{ receipt: "create" }` | Key extracted by an earlier write’s `receipt` rule. |

A new search clears previous results and details. Changing or clearing a
selection discards reads triggered by `onSelect` or using `selected`
arguments. Write receipts remain available. Loading, no records and errors
have distinct messages. Retry a failed read with the same control.
Buttons wait for their inputs. Each write requires review of the actual
arguments. Cancelling keeps the draft. Retry a rejected step separately.

If a tool reports a partial failure, use `raw: true` and show the returned
fields through `from` on `detail`, `text` or `status`. A failed reply
keeps the error visible and supplies no `result` or `receipt` binding.

For a write that returns a key, declare `receipt` with `paths`, a `label`
and a `missing` message. The first nonblank string or numeric key wins.
Use `as: "positiveInteger"` for an Issue number. Try `"/number"` or
`{ path: "/url", numberAfter: "issues" }` for URLs ending in `/issues/N`.
GitHub’s global `id` cannot identify the Issue for comments. Optional
`linkPrefix` builds a link with the encoded key. The key enables subsequent
buttons without triggering them. A receipt, a missing key or a lost reply
locks the write on that page. Verify uncertain outcomes at the source.
A tool reply alone does not establish business success.

For excerpts add `quote` to a `text` component with `path`. Bind `title`
and `url` to the selected record and `query` to the submitted search.
Users can select text within a component, point to a component or crop a
region. They can add a note, then copy or send the selection. Read the
temporary reference via `read_workbench_selection` within ten minutes.

## Custom components inside a preset

Give each component a short `label`. Its script runs once after the HTML
loads in an isolated frame with the shared CSS. Use local DOM APIs and
`textContent` for data. External scripts, network access and host credentials
are unavailable. Use flexible widths and let content determine height.
Script errors appear beside the component.

`bench.subscribe(listener)` sends the initial state and each update. It
returns an unsubscribe function. Render from these fields inside the listener.

- `baseRows` holds `{ key, record }` pairs after the outer filters. `rows`
  contains the visible subset after the shared `filterKeys` filter. Use
  `baseRows` for a chart so other days stay clickable. Keys are strings.
- `selectedKey` is the selected row key or `null`. `inputs[id]` is the
  current value of a preset control. For a local CommonMark preview,
  `bench.markdown(inputs.body)` returns HTML with literal HTML escaped.
- `results[id]` appears when a call starts. Check `pending`, submitted
  `inputs`, returned `value`, any `receipt` and `error` (message, code
  and optional result).

Run commands from user interactions. Calling them inside a subscription
can repeat the action on each update.

- `bench.filter(keys)` replaces the shared row key filter. Pass `[]` to
  show none or `null` to clear. Changing outer filters or loading a new
  collection clears it.
- `bench.select(key)` picks a visible row and runs any list or table
  `onSelect` read. Pass `null` to clear.
- `bench.setInput(id, value)` sets editable text or search strings, or
  an exact typed select option.
- `bench.call(id)` triggers a declared preset call with its existing
  bindings, permissions, confirmation and receipt rules. It takes only
  the ID. Watch `results[id]` for updates.

Give chart buttons an `aria-label` with the date and count. In annotation mode,
clicking a bar captures its label without filtering. Users can quote text
inside a component or crop a PNG across it and neighboring components.
Use the same `read_workbench_selection` flow for all three.

## Top-level custom views

Keep `columns` for a companion beside a table. It moves below the table
on narrow screens. Omit `columns` for a full custom view. With `query`
or `queries`, either layout needs a unique, stable `rowKey` such as `/id`.
An input-only view can start with just `id`, `title`, `custom` and `calls`.
Users can annotate the view as a whole. Cropping inside it is unavailable.

Request `example` for a chart alongside a table, `actionExample` for a
row action with text, `searchExample` for interactive reading or
`callExample` for a standalone form with two writes and a read.

Supply a markup fragment in `custom.html`, optional styles in `custom.css`
and a plain browser script in `custom.js`. The script runs once after the
markup is ready. Use local DOM APIs without imports, remote assets, network
requests or host APIs. Treat records as untrusted data. Display strings
with `textContent` and keep user input outside elements replaced on updates.

- `bench.subscribe(({ rows, selectedKey }) => { … })` receives the first
  state and each change. Each visible row has a string `key` and its query
  `record`. The current `selectedKey` is a string or `null`.
- Call `bench.select(key)` from a user interaction or `bench.select(null)`
  to clear. Filtering out the current row also clears the selection.

## Read and write from a custom view

Use `calls` and `await bench.call(id, inputs)` for new scripts. The view
decides when to call a tool and how to use the result.

- Give each call a unique `id`. Copy `source` and `tool` from
  `list_source_tools`. Set `access` to `"read"` or `"write"` according to
  the granted permission. Put fixed values in `args` and list dynamic
  argument names in `inputArgs`. Bind each required argument once.
- Pass exactly those dynamic names in `inputs`, or omit it for a fixed
  call. Preserve JSON types, including finite numbers, booleans, arrays
  and objects. An empty number field gives `NaN` via `valueAsNumber`.
  Check the field before calling. Use form fields, a selected record,
  local calculations or a previous result. Keep editing and draft previews local.
- Start calls from a user interaction. Capture the submitted values,
  then await each step. For each write the outer page shows the source,
  tool and actual arguments for confirmation. Reads skip this step.
- A resolved call returns `structuredContent` when present, otherwise
  parsed JSON text, plain text or `null` when there is no text.
  Use `await bench.call(id, inputs, { raw: true })` for all `content`
  blocks alongside any `structuredContent`, without protocol metadata.
  If the tool reports `isError: true`, a raw call rejects with
  `error.code === 'failed'` and the same content fields on `error.result`.
  Check the business result before continuing or offering a retry.
  No feedback rule or result link is required.
- Catch errors and inspect `error.code`. Keep drafts on `cancelled`.
  On `failed`, show `error.message`, preserve earlier results and let
  the user retry only the failed step. The outer page offers reconnection
  when available. On `no-reply` the write may have succeeded. Stop and
  ask the user to check the source before retrying. Never retry automatically.

In `callExample`, replace `YOUR-OWNER` and `YOUR-REPO` in every call with
the same authorized GitHub repository. Adapt `source` if needed. The form
uses the new Issue number from the create receipt or its URL for an
optional comment and a detail read. GitHub's global `id` is a different
value. If the comment fails, keep the Issue number and submit just the
edited comment. If reading details fails, keep the Issue and any posted
comment visible and retry only the read. For another service, adapt the
tools, fields and receipt handling together.

## Interactive reads and excerpts

The existing `reads` and `bench.read` API supports text inputs for read-only
searches. The reusable `searchExample` works with a configured
`openai-docs` source. For other tasks, preview both the search and a detail
call using fields from an actual result.

- Give each entry in `reads` a unique `id`, a `source` and a read-only `tool`.
  Put constants in `args`. List dynamic text argument names in `inputArgs`.
  Pass exactly those names as strings to `await bench.read(id, inputs)`.
  The promise returns the structured value or plain text and rejects on error.
- Wait for submission. Use a second read on result click. Show the submitted
  query and source, keep results in view, clear old details and ignore late
  responses. Distinguish loading, empty results and errors with a retry path.
- Let the user select text in the detail and click a button to call
  `bench.quote(text, { title, url, query })`. Preserve the selection on
  button mousedown with `event.preventDefault()`. Pass the visible source
  and the query that produced the result. This replaces the excerpt in the
  question draft. The user reviews it and decides whether to send or copy.

## Built-in row actions

Use the returned `actionExample` for a working note form. Adapt its
`source`, `tool` and parameters to a writable entry from `list_source_tools`.
Bind each tool argument once. Put constants in `args`, map fields from the
selected record in `rowArgs`, and list user-supplied text names in
`inputArgs`. Include all required arguments. Use `feedback` for ordered
result rules or `resultUrlPath` for a link.

For example, declare `inputArgs: ["note"]` and call
`bench.requestAction("add-note", { note: textarea.value })` from a button.
Disable it until a row is selected. Actions with inputs use the custom
view. Other actions also have table buttons. A request opens a review
in the standalone workbench. Only the user's confirmation submits it.
If the receipt is unclear, check the source before retrying.
