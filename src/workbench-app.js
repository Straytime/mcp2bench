import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { build } from 'esbuild';
import { z } from 'zod';
import { identifier, readPointer, readTable, webUrl } from './workbenches.js';

const uri = 'ui://mcp2bench/workbench.html';
let view;

export function registerWorkbenchApp(mcp, { sources, store, summary, crops }) {
  registerAppResource(mcp, 'Saved workbench', uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await (view ??= buildView()) }],
  }));
  registerAppTool(mcp, 'open_workbench', {
    description: 'Open a saved workbench in the current conversation. The user can send text, point to an element or share a crop. Use read_workbench_crop with the supplied reference to see a crop. Use any element or row reference and the configured read-only MCP tools to investigate questions. Tell the user which details are unavailable if a source lacks access or detail.',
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
        columns,
        filters,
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
  registerAppTool(mcp, 'stage_workbench_crop', {
    description: 'Temporarily hold the PNG crop the user confirmed in the workbench App.',
    inputSchema: { png: z.base64().startsWith('iVBORw0KGgo').max(3_000_000) },
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ png }) => {
    const reference = randomUUID();
    crops.set(reference, png);
    setTimeout(() => crops.delete(reference), 10 * 60_000).unref();
    return { content: [{ type: 'text', text: reference }] };
  });
  mcp.registerTool('read_workbench_crop', {
    description: 'Read the exact PNG crop the user selected in a workbench. Use the temporary reference from their message.',
    inputSchema: { reference: z.uuid() },
    annotations: { readOnlyHint: true },
  }, async ({ reference }) => {
    const png = crops.get(reference);
    if (!png) return { isError: true, content: [{ type: 'text', text: 'This crop is no longer available. Ask the user to share it again.' }] };
    return { content: [{ type: 'image', mimeType: 'image/png', data: png }] };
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
