import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const sourceId = /^source-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const sourceEndpoint = z.url({ protocol: /^https?$/ }).refine(value => {
  const endpoint = URL.parse(value);
  return endpoint && !endpoint.username && !endpoint.password && !endpoint.hash;
}, 'Provide the MCP endpoint URL without credentials or a fragment.');

export const sourceConnectionRequest = z.strictObject({
  source: z.string().regex(sourceId).optional(),
  url: sourceEndpoint.optional().describe('Remote Streamable HTTP endpoint. With cursorConnector, use it as the direct fallback.'),
  cursorConnector: z.string().trim().min(1).refine(name => name !== '*', 'Select one Cursor connector by name.').optional()
    .describe('Exact connector name in the Cursor account Dashboard.'),
  label: z.string().trim().min(1).optional(),
}).refine(({ source, url, cursorConnector, label }) => source ? !url && !cursorConnector && !label : Boolean(url || cursorConnector),
  'Select a Cursor connector, provide a new URL or reopen an existing source.');

export const sourceConnectionPath = source => `/sources/${source}/connect`;
export const canEditEndpoint = source => source.cursorConnector && (!source.credential || source.credential.type === 'cursor');
export const canAllowRead = tool => tool.annotations?.readOnlyHint === undefined && tool.annotations?.destructiveHint !== true;
export const canAllowWrite = tool => tool.annotations?.readOnlyHint !== true;

export class SourceConnectionError extends Error {
  constructor(source, detail, reconnectUrl) {
    super(`Source "${source.label}": ${detail} Open ${reconnectUrl}.`);
    this.detail = detail;
    this.reconnectUrl = reconnectUrl;
  }
}

export function createSourceConnectionStore(dataDir) {
  const directory = join(dataDir, 'source-connections');
  const filename = source => join(directory, source + '.json');
  const operations = new Map();

  async function get(source) {
    if (!sourceId.test(source)) return null;
    try {
      return JSON.parse(await readFile(filename(source), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function list() {
    let names;
    try {
      names = await readdir(directory);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const ids = names.filter(name => name.endsWith('.json')).sort().map(name => name.slice(0, -5));
    return (await Promise.all(ids.map(get))).filter(Boolean);
  }

  async function save(record) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, '.' + randomUUID());
    try {
      await writeFile(temporary, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(temporary, filename(record.source));
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function reserve({ url, label, cursorConnector }) {
    const endpoint = url && new URL(url);
    const record = {
      source: 'source-' + randomUUID(), label: label ?? cursorConnector ?? endpoint.host,
      ...(endpoint && { url: endpoint.href }), ...(cursorConnector && { cursorConnector }),
    };
    await save(record);
    return record;
  }

  async function withConnection(source, run) {
    // An OAuth refresh can rotate the source's refresh token.
    const previous = operations.get(source) ?? Promise.resolve();
    const task = previous.then(async () => run(await get(source)));
    const settled = task.catch(() => {});
    operations.set(source, settled);
    try {
      return await task;
    } finally {
      if (operations.get(source) === settled) operations.delete(source);
    }
  }

  return { get, list, save, reserve, withConnection };
}
