import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { browserScript } from './browser.js';
import { css } from './design.js';
import { identifier, readPointer, readTable, webUrl } from './workbenches.js';

const uri = 'ui://mcp2bench/workbench.html';
let view;

export function registerWorkbenchApp(mcp, { sources, store, summary, crops, drafts }) {
  registerAppResource(mcp, 'Saved workbench', uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await (view ??= buildView()) }],
  }));
  registerAppTool(mcp, 'open_workbench', {
    description: 'Load a saved workbench. Always include the standalone URL as a clickable link in your reply. Do not claim the host displayed the workbench in chat. Some hosts show only text. In hosts that support MCP Apps, users can send text, point to an element or share a crop. Use read_workbench_crop with the supplied reference to see a crop. Use any element or row reference and the configured read-only MCP tools to investigate questions. Tell the user which details are unavailable if a source lacks access or detail.',
    inputSchema: { id: identifier },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: uri } },
  }, async ({ id }) => {
    const workbench = await store.get(id);
    if (!workbench) return { isError: true, content: [{ type: 'text', text: `No saved workbench with id "${id}".` }] };

    const { columns, filters = [], rows, custom, actions } = await readTable(workbench, sources);
    const details = summary(workbench);
    return {
      content: [{ type: 'text', text: `Loaded ${workbench.title}. Include [Open in browser](${details.url}) in your reply. The host may show only text.` }],
      structuredContent: {
        ...details,
        canAsk: workbench.rowKey !== undefined,
        columns,
        custom,
        actions,
        filters,
        rows: rows.map(({ key, record, source, cells }) => ({
          key, source, cells, ...(custom && { record }),
          links: cells.map(webUrl),
          filterValues: filters.map(({ path }) => {
            const value = readPointer(record, path);
            return typeof value === 'string' ? value : null;
          }),
        })),
      },
    };
  });
  registerAppTool(mcp, 'stage_workbench_draft', {
    description: 'Pass a draft to the standalone workbench for the user to review. Does not execute an action.',
    inputSchema: { workbench: identifier, id: identifier, key: z.string(), inputs: z.record(z.string(), z.string()) },
    _meta: { ui: { visibility: ['app'] } },
  }, async draft => stage(drafts, draft));
  registerAppTool(mcp, 'stage_workbench_crop', {
    description: 'Temporarily hold the PNG crop the user confirmed in the workbench App.',
    inputSchema: { png: z.base64().startsWith('iVBORw0KGgo').max(3_000_000) },
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ png }) => stage(crops, png));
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

function stage(items, value) {
  const reference = randomUUID();
  items.set(reference, value);
  setTimeout(() => items.delete(reference), 10 * 60_000).unref();
  return { content: [{ type: 'text', text: reference }] };
}

async function buildView() {
  const [html, script] = await Promise.all([
    readFile(new URL('./workbench-view.html', import.meta.url), 'utf8'),
    browserScript('./workbench-view.js'),
  ]);
  return html.replace('/* bench style */', () => css).replace('<!-- app script -->', () => script);
}
