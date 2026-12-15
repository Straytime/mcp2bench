# MCP2bench

Use the built-in columns, filters and row actions first. Add `custom` for a
visualization, an input or a layout that the table cannot express. Start with
the returned `example` and adapt it to fields from `preview_source_tool`.

## Layout and style

- The runner supplies the title, filters and navigation. Put one short heading
  and the most useful comparison or next step at the top of the custom area.
- Keep `columns` for a table with a companion view. Omit `columns` for a full
  custom view. Both layouts need a unique, stable `rowKey` such as `/id`.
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
`preview_workbench_draft` checks syntax and reads live data without running
the script. Use `save_workbench` with the same ID to keep the address.
Check interaction in the saved view.
