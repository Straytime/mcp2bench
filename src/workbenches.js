import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).describe('Stable lowercase URL slug with digits and hyphens.');
export const pointer = z.string().regex(/^(?:\/(?:[^~]|~[01])*)?$/)
  .describe('JSON Pointer such as /runs/0/url. The empty string selects the whole value.');

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const querySchema = z.strictObject({
  source: z.string().min(1),
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
  resultPath: pointer.optional().describe('Path from the tool result to the array of records; omit for an array result.'),
  rowFields: z.record(z.string(), scalar).optional()
    .describe('Literal fields added to each object record, for example a repository name omitted by the tool.'),
  where: z.strictObject({ path: pointer, equals: scalar }).optional()
    .describe('Keep records whose field exactly matches the specified value.'),
});

const actionSchema = z.strictObject({
  id: identifier,
  label: z.string().trim().min(1),
  source: z.string().min(1),
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional().describe('Fixed tool arguments, such as a target repository.'),
  rowArgs: z.record(z.string(), pointer)
    .describe('Tool argument names mapped to JSON Pointers in the selected record.'),
  resultUrlPath: pointer.describe('Path to the HTTP(S) result link in the tool response.'),
});

export const workbenchSchema = z.strictObject({
  id: identifier,
  title: z.string().trim().min(1),
  query: querySchema,
  rowKey: pointer.optional().describe('Path to a unique stable string or number on each record.'),
  columns: z.array(z.strictObject({
    label: z.string().trim().min(1),
    path: pointer,
    type: z.enum(['text', 'link']).optional().describe('Text by default; link renders a web address.'),
  })).min(1),
  actions: z.array(actionSchema).optional().describe('Row actions shown on the saved workbench. Requires a stable rowKey.'),
}).superRefine(({ actions, rowKey }, context) => {
  if (!actions?.length) return;
  if (rowKey === undefined) {
    context.addIssue({ code: 'custom', path: ['rowKey'], message: 'Actions require a stable rowKey.' });
  }
  if (new Set(actions.map(action => action.id)).size !== actions.length) {
    context.addIssue({ code: 'custom', path: ['actions'], message: 'Actions must have unique ids.' });
  }
});

export function readPointer(value, path) {
  if (path === '') return value;
  return path.slice(1).split('/').reduce((current, segment) => {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    return current !== null && typeof current === 'object' && Object.hasOwn(current, key)
      ? current[key]
      : undefined;
  }, value);
}

export async function readTable(workbench, sources) {
  const { id, title, query, rowKey, columns } = workbench;
  const result = await sources.read(query);
  const records = readPointer(result, query.resultPath ?? '');
  if (!Array.isArray(records)) {
    throw new Error(`Expected an array from "${query.source}/${query.tool}" at ${JSON.stringify(query.resultPath ?? '')}.`);
  }

  const augmentedRecords = query.rowFields ? records.map(record => ({ ...record, ...query.rowFields })) : records;
  const matchingRecords = query.where
    ? augmentedRecords.filter(record => readPointer(record, query.where.path) === query.where.equals)
    : augmentedRecords;

  const keys = new Set();
  const rows = matchingRecords.map((record, index) => {
    const keyValue = rowKey === undefined ? index : readPointer(record, rowKey);
    if ((typeof keyValue !== 'string' && typeof keyValue !== 'number') || keyValue === '') {
      throw new Error(`Record ${index + 1} needs a string or number at rowKey "${rowKey}".`);
    }
    const key = String(keyValue);
    if (keys.has(key)) throw new Error(`Duplicate row key "${key}". Choose a unique rowKey.`);
    keys.add(key);
    return { key, record, cells: columns.map(({ path }) => readPointer(record, path) ?? null) };
  });
  const actions = workbench.actions?.map(({ id, label }) => ({ id, label }));
  return { id, title, columns, rows, ...(actions?.length && { actions }) };
}

export async function previewWorkbench(workbench, sources) {
  const table = await readTable(workbench, sources);
  for (const column of table.columns) {
    if (table.rows.length && table.rows.every(row => readPointer(row.record, column.path) === undefined)) {
      throw new Error(`Column "${column.label}" has no field at path "${column.path}".`);
    }
  }
  for (const action of workbench.actions ?? []) {
    await sources.checkWrite(action);
    for (const { record } of table.rows) actionArgs(action, record);
  }
  return { ...table, rows: table.rows.map(({ key, cells }) => ({ key, cells })) };
}

export async function runRowAction(workbench, action, rowKey, sources) {
  const { rows } = await readTable(workbench, sources);
  const row = rows.find(({ key }) => key === rowKey);
  if (!row) return { status: 'missing-row' };
  const args = actionArgs(action, row.record);
  const result = await sources.write({ ...action, args });
  const url = webUrl(readPointer(result, action.resultUrlPath));
  return url ? { status: 'success', url } : { status: 'unknown' };
}

function actionArgs(action, record) {
  const fields = Object.entries(action.rowArgs).map(([argument, path]) => {
    const value = readPointer(record, path);
    if (value === undefined) {
      throw new Error(`Action "${action.label}" needs a field at "${path}" for argument "${argument}".`);
    }
    return [argument, value];
  });
  return { ...action.args, ...Object.fromEntries(fields) };
}

export function webUrl(value) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  return url && ['http:', 'https:'].includes(url.protocol) ? url.href : null;
}

export function createWorkbenchStore(dataDir) {
  const directory = join(dataDir, 'workbenches');
  const filename = id => join(directory, id + '.json');

  async function get(id) {
    try {
      return workbenchSchema.parse(JSON.parse(await readFile(filename(id), 'utf8')));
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

  async function save(workbench) {
    await mkdir(directory, { recursive: true });
    const temporary = join(directory, '.' + randomUUID());
    try {
      await writeFile(temporary, JSON.stringify(workbench, null, 2) + '\n');
      await rename(temporary, filename(workbench.id));
    } finally {
      await rm(temporary, { force: true });
    }
  }

  return { get, list, save };
}
