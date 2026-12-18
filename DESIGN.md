# MCP2bench

Use the built-in columns, filters and row actions first. Add `custom` for a
visualization, an input or a layout that the table cannot express. Start with
the returned `example` for a chart, `searchExample` for interactive reading,
or `actionExample` for a confirmed write. Discover tools with
`list_source_tools` and adapt the example to real `preview_source_tool` results.

## Layout and style

- The runner supplies the title, filters, navigation and a clear-selection
  button when there are records. Put one short heading
  and the most useful comparison or next step at the top of the custom area.
- Keep `columns` for a table with a companion view. Omit `columns` for a full
  custom view. With `query` or `queries`, either layout needs a unique,
  stable `rowKey` such as `/id`. An input-only view can start with just
  `id`, `title`, `custom` and `reads`.
  Use flexible widths and wrapping. The companion stacks below the table on
  narrow screens.
- The returned CSS is already loaded in both areas. Inherit the system font,
  use `h2` for a section title and `.muted` for secondary text. Use
  `--space` (8px) for related controls and double it between groups.
- Use `--ink` on `--surface`, `--line` for separators and `--accent` for
  actions. Native labelled controls include focus and disabled states.
  Use `aria-pressed` for selections, `.primary` for the main button,
  `role="status"` for updates and `role="alert"` for errors. Pair color
  with text. Show a helpful message when no rows match.

## Data and interaction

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

Use `get_workbench({ id })` to edit an existing definition.
`preview_workbench_draft` checks syntax and tool contracts. It runs fixed
queries and skips the custom script and on-demand reads. Use `save_workbench`
with the same ID to keep the address. Check interaction in the saved view.

## Interactive reads and excerpts

For a reusable search, start with `searchExample`. It works with a configured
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

## Workbench actions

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
