import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const sourceId = /^source-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const sourceConnectionRequest = z.strictObject({
  source: z.string().regex(sourceId).optional(),
  url: z.url({ protocol: /^https?$/ }).refine(value => {
    const endpoint = URL.parse(value);
    return endpoint && !endpoint.username && !endpoint.password && !endpoint.hash;
  }, 'Provide the MCP endpoint URL without credentials or a fragment.').optional(),
  label: z.string().trim().min(1).optional(),
}).refine(({ source, url, label }) => source ? !url && !label : Boolean(url), 'Provide a new URL or reopen an existing source.');

export const sourceConnectionPath = source => `/sources/${source}/connect`;
export const canAllowWrite = tool => tool.annotations?.readOnlyHint !== true;

export function createSourceConnectionStore(dataDir) {
  const directory = join(dataDir, 'source-connections');
  const filename = source => join(directory, source + '.json');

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

  async function reserve({ url, label }) {
    const endpoint = new URL(url);
    const record = { source: 'source-' + randomUUID(), label: label ?? endpoint.host, url: endpoint.href };
    await save(record);
    return record;
  }

  return { get, list, save, reserve };
}
