import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { build } from 'esbuild';
import { identifier, readPointer, readTable, webUrl } from './workbenches.js';

const uri = 'ui://mcp2bench/workbench.html';
let view;

export function registerWorkbenchApp(mcp, { sources, store, summary }) {
  registerAppResource(mcp, 'Saved workbench', uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await (view ??= buildView()) }],
  }));
  registerAppTool(mcp, 'open_workbench', {
    description: 'Open a saved workbench in the current conversation. The user can message the current conversation from the workbench. Use any supplied row reference and the configured read-only MCP tools to investigate questions. Tell the user which details are unavailable if a source lacks access or detail.',
    inputSchema: { id: identifier },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: uri } },
  }, async ({ id }) => {
    const workbench = await store.get(id);
    if (!workbench) return { isError: true, content: [{ type: 'text', text: `No saved workbench with id "${id}".` }] };

    const { columns, filters = [], rows } = await readTable(workbench, sources);
    const details = summary(workbench);
    return {
      content: [{ type: 'text', text: `Opened ${workbench.title}. Standalone URL: ${details.url}` }],
      structuredContent: {
        ...details,
        canAsk: workbench.rowKey !== undefined,
        columns: columns.map(({ label, type }) => ({ label, type })),
        filters: filters.map(({ label }) => label),
        rows: rows.map(({ key, record, source, cells }) => ({
          key, source, cells,
          links: cells.map(webUrl),
          filterValues: filters.map(({ path }) => {
            const value = readPointer(record, path);
            return typeof value === 'string' ? value : null;
          }),
        })),
      },
    };
  });
}

async function buildView() {
  const [html, script] = await Promise.all([
    readFile(new URL('./workbench-view.html', import.meta.url), 'utf8'),
    build({
      entryPoints: [fileURLToPath(new URL('./workbench-view.js', import.meta.url))],
      bundle: true,
      minify: true,
      write: false,
      target: 'es2022',
    }),
  ]);
  return html.replace('<!-- app script -->', () => `<script>${script.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
}
