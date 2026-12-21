import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Script } from 'node:vm';
import { transform } from 'esbuild';
import { parseFragment } from 'parse5';
import { z } from 'zod';
import { missingReceipt, readPointer, reviewAction, reviewCall, webUrl } from './records.js';
import { normalizeSavedSource, sourceLabel, sourceReference } from './sources.js';

export { readPointer, webUrl };

export const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).describe('Stable lowercase URL slug with digits and hyphens.');
export const pointer = z.string().regex(/^(?:\/(?:[^~]|~[01])*)?$/)
  .describe('JSON Pointer such as /runs/0/url. The empty string selects the whole value.');

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const equalityPredicate = z.strictObject({ path: pointer, equals: scalar });

const querySchema = z.strictObject({
  source: sourceReference,
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
  resultPath: pointer.optional().describe('Path from the tool result to the array of records; omit for an array result.'),
  rowFields: z.record(z.string(), scalar).optional()
    .describe('Literal fields added to each object record, for example a repository name omitted by the tool.'),
  where: equalityPredicate.optional()
    .describe('Keep records whose field exactly matches the specified value.'),
});

const readSchema = z.strictObject({
  id: identifier,
  source: sourceReference,
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional().describe('Fixed tool arguments.'),
  inputArgs: z.array(z.string().min(1)).min(1).optional()
    .describe('Text tool arguments supplied by the custom view through bench.read.'),
});

const reference = z.union([
  z.strictObject({ input: identifier }),
  z.strictObject({ selected: pointer, fallback: scalar.optional() }),
  z.strictObject({ result: identifier, path: pointer }),
  z.strictObject({ receipt: identifier }),
  z.strictObject({ submitted: identifier, name: z.string().min(1) }),
]);

const label = z.string().trim().min(1);
const receipt = z.strictObject({
  paths: z.array(z.union([pointer, z.strictObject({ path: pointer, numberAfter: label })])).min(1),
  as: z.literal('positiveInteger').optional(),
  label, missing: label,
  linkPrefix: z.string().refine(value => webUrl(value) !== null, 'Provide an HTTP(S) link prefix.').optional(),
});

const callSchema = readSchema.extend({
  receipt: receipt.optional(),
  access: z.enum(['read', 'write']),
  raw: z.boolean().optional().describe('Expose full content blocks and structuredContent to preset components.'),
  inputArgs: z.union([z.array(z.string().min(1)).min(1), z.record(z.string().min(1), reference)]).optional()
    .describe('Map argument names to preset bindings, or list argument names for custom bench.call.'),
});

const actionSchema = z.strictObject({
  id: identifier,
  label: z.string().trim().min(1),
  source: sourceReference,
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional().describe('Fixed tool arguments, such as a target repository.'),
  rowArgs: z.record(z.string(), pointer)
    .describe('Tool argument names mapped to JSON Pointers in the selected record.'),
  inputArgs: z.array(z.string().min(1)).min(1).optional()
    .describe('Text tool arguments supplied by the custom view through bench.requestAction.'),
  feedback: z.array(z.strictObject({
    when: equalityPredicate.describe('Match a field in the tool result to the specified value.'),
    message: z.string().trim().min(1).describe('Text shown on the result page when this rule matches.'),
    resultUrlPath: pointer.optional().describe('Path to the optional HTTP(S) link shown when this rule matches.'),
  })).min(1).optional().describe('Feedback rules checked in order. Only the first match is shown. Required without resultUrlPath.'),
  resultUrlPath: pointer.optional().describe('Path to the HTTP(S) result link for actions without feedback rules.'),
}).refine(({ feedback, resultUrlPath }) => feedback !== undefined || resultUrlPath !== undefined, {
  path: ['feedback'],
  message: 'Provide feedback rules or resultUrlPath.',
});

function hasDuplicateIds(items = []) {
  return new Set(items.map(item => item.id)).size !== items.length;
}

const field = z.strictObject({ label, path: pointer });
const columns = z.array(field.extend({
  type: z.enum(['text', 'link']).optional().describe('Text by default; link renders a web address.'),
})).min(1);
const component = z.strictObject({ label: label.optional() });
const customView = z.strictObject({
  html: z.string().min(1),
  css: z.string().optional(),
  js: z.string().min(1),
});
const collection = component.extend({
  from: identifier.optional(), path: pointer.optional(), onSelect: identifier.optional(),
});
const quote = z.strictObject({ title: reference.optional(), url: reference.optional(), query: reference.optional() });
const preset = z.discriminatedUnion('type', [
  customView.extend({ type: z.literal('custom'), label: label.optional() }),
  component.extend({ type: z.enum(['row', 'stack', 'grid', 'form']), get children() { return z.array(preset).min(1); } }),
  component.extend({ type: z.literal('split'), get children() { return z.array(preset).length(2); } }),
  component.extend({
    type: z.literal('tabs'),
    get tabs() { return z.array(z.strictObject({ label, content: preset })).min(1); },
  }),
  component.extend({ type: z.literal('search'), label, id: identifier, placeholder: z.string().optional(), call: identifier }),
  component.extend({
    type: z.literal('input'), label, id: identifier, placeholder: z.string().optional(),
    rows: z.number().int().positive().optional(), required: z.boolean().optional(),
  }),
  component.extend({
    type: z.literal('select'), label, id: identifier,
    options: z.array(z.strictObject({ label, value: scalar })).min(1),
  }),
  component.extend({ type: z.literal('button'), label, call: identifier, variant: z.literal('secondary').optional() }),
  collection.extend({ type: z.literal('list'), fields: z.array(field).min(1) }),
  collection.extend({ type: z.literal('table'), fields: columns }),
  component.extend({ type: z.literal('detail'), from: identifier.optional(), fields: columns }),
  component.extend({
    type: z.enum(['text', 'status']), from: identifier.optional(), path: pointer.optional(),
    value: z.string().optional(), bind: reference.optional(), quote: quote.optional(),
  }).refine(({ value, path, bind }) => [value, path, bind].filter(x => x !== undefined).length === 1,
    'Provide exactly one of value, path or bind.'),
]);

export const workbenchSchema = z.strictObject({
  id: identifier,
  title: z.string().trim().min(1),
  query: querySchema.optional().describe('A single read query. Use either query or queries.'),
  queries: z.array(querySchema).min(1).optional()
    .describe('Read queries whose records are combined in one table, in declaration order. Use either query or queries.'),
  calls: z.array(callSchema).min(1).optional()
    .describe('Named tool calls for the preset or custom view, with or without a fixed query.'),
  reads: z.array(readSchema).min(1).optional()
    .describe('Named read-only calls for the custom view. Can be used without query, queries or rowKey.'),
  rowKey: pointer.optional().describe('Path to a stable string or number that is unique across all records.'),
  custom: customView.optional().describe('Isolated browser view. See get_workbench_design for the API and styles. Requires rowKey with query or queries.'),
  preset: preset.optional().describe('Compose built-in components for query records and shared selection.'),
  columns: columns.optional().describe('Built-in table, optionally alongside custom. For a preset table use fields instead.'),
  filters: z.array(z.strictObject({
    id: identifier.describe('Unique URL parameter name for this filter.'),
    label: z.string().trim().min(1),
    path: pointer.describe('Path to a string field on each record.'),
  })).optional().describe('Dropdown filters populated with the current records, such as repository or branch.'),
  actions: z.array(actionSchema).optional().describe('Row actions shown on the saved workbench. Requires a stable rowKey.'),
}).superRefine(({ actions, calls, columns, custom, filters, preset, queries, query, reads, rowKey }, context) => {
  if (!columns && !custom && !preset) {
    context.addIssue({ code: 'custom', path: ['columns'], message: 'Provide columns, a preset or a custom view.' });
  }
  if (preset && (columns || custom || actions?.length)) {
    context.addIssue({ code: 'custom', path: ['preset'], message: 'Use preset without columns, custom or row actions.' });
  }
  if ((custom || preset) && (query || queries) && rowKey === undefined) {
    context.addIssue({ code: 'custom', path: ['rowKey'], message: 'A custom or preset view requires a stable rowKey.' });
  }
  if (query && queries) {
    context.addIssue({ code: 'custom', path: ['queries'], message: 'Provide only one of query or queries.' });
  }
  if (!query && !queries && (!(reads || calls) || columns || filters?.length || actions?.length)) {
    context.addIssue({ code: 'custom', path: ['queries'], message: 'Provide query or queries unless using calls or custom reads.' });
  }
  for (const [field, items] of Object.entries({ calls, reads })) {
    if (items && !custom && !(field === 'calls' && preset)) {
      context.addIssue({ code: 'custom', path: [field], message: `${field} require a custom view.` });
    }
    if (hasDuplicateIds(items)) {
      context.addIssue({ code: 'custom', path: [field], message: `${field} must have unique ids.` });
    }
  }
  for (const call of calls ?? []) {
    if (call.receipt && (!preset || call.access !== 'write')) {
      context.addIssue({ code: 'custom', path: ['calls'], message: `Call "${call.id}" receipt requires a preset write.` });
    }
    if (call.inputArgs && Array.isArray(call.inputArgs) === Boolean(preset)) {
      const expected = preset ? 'a map of preset bindings' : 'an array of argument names';
      context.addIssue({ code: 'custom', path: ['calls'], message: `Call "${call.id}" inputArgs must be ${expected}.` });
    }
  }
  if (hasDuplicateIds(filters)) {
    context.addIssue({ code: 'custom', path: ['filters'], message: 'Filters must have unique ids.' });
  }
  if (!actions?.length) return;
  if (rowKey === undefined) {
    context.addIssue({ code: 'custom', path: ['rowKey'], message: 'Actions require a stable rowKey.' });
  }
  if (hasDuplicateIds(actions)) {
    context.addIssue({ code: 'custom', path: ['actions'], message: 'Actions must have unique ids.' });
  }
});

function matches(value, { path, equals }) {
  return readPointer(value, path) === equals;
}

async function readRecords(query, sources) {
  const result = await sources.read(query);
  const records = readPointer(result, query.resultPath ?? '');
  if (!Array.isArray(records)) {
    throw new Error(`Expected an array from "${sourceLabel(query.source)}/${query.tool}" at ${JSON.stringify(query.resultPath ?? '')}.`);
  }

  const augmentedRecords = query.rowFields ? records.map(record => ({ ...record, ...query.rowFields })) : records;
  return query.where
    ? augmentedRecords.filter(record => matches(record, query.where))
    : augmentedRecords;
}

export async function readTable(workbench, sources) {
  const { id, title, query, queries = query ? [query] : [], rowKey, columns = [], filters, custom, preset } = workbench;
  const records = (await Promise.all(queries.map(async item =>
    (await readRecords(item, sources)).map(record => ({ record, source: item.source }))))).flat();
  const keys = new Set();
  const rows = records.map(({ record, source }, index) => {
    const keyValue = rowKey === undefined ? index : readPointer(record, rowKey);
    if ((typeof keyValue !== 'string' && typeof keyValue !== 'number') || keyValue === '') {
      throw new Error(`Record ${index + 1} needs a string or number at rowKey "${rowKey}".`);
    }
    const key = String(keyValue);
    if (keys.has(key)) throw new Error(`Duplicate row key "${key}". Choose a unique rowKey.`);
    keys.add(key);
    return { key, record, source, cells: columns.map(({ path }) => readPointer(record, path) ?? null) };
  });
  const actions = workbench.actions?.map(({ id, label }) => ({ id, label }));
  return { id, title, columns, rows, ...(custom && { custom }), ...(preset && { preset }), ...(filters?.length && { filters }), ...(actions?.length && { actions }) };
}

export function publicRows({ rows, custom, preset }, { includeSource = false } = {}) {
  return rows.map(({ key, source, cells, record }) => ({
    key, ...(includeSource && { source }), cells, ...((custom || preset) && { record }),
  }));
}

function checkControlTags(node) {
  const { tagName, sourceCodeLocation } = node;
  if (['button', 'label', 'select', 'textarea', 'form'].includes(tagName) && !sourceCodeLocation.endTag) {
    throw new Error(`custom.html:${sourceCodeLocation.startLine} Missing </${tagName}>.`);
  }
  for (const child of node.childNodes ?? []) checkControlTags(child);
}

async function validateCustom({ html, css, js }) {
  const fragment = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError({ startLine, code }) {
      throw new Error(`custom.html:${startLine} ${code}`);
    },
  });
  checkControlTags(fragment);
  if (css) {
    const { warnings } = await transform(css, { loader: 'css', sourcefile: 'custom.css' });
    const problem = warnings.find(({ id }) => id === 'css-syntax-error');
    if (problem) throw new Error(`custom.css:${problem.location.line} ${problem.text}`);
  }
  try {
    new Script(js, { filename: 'custom.js' });
  } catch (error) {
    throw new Error(`${error.stack.split('\n')[0]} ${error.message}`);
  }
}

export function* components(component) {
  yield component;
  for (const child of component.children ?? []) yield* components(child);
  for (const tab of component.tabs ?? []) yield* components(tab.content);
}

function validatePreset({ preset, calls = [], query, queries }, rows) {
  const parts = [...components(preset)];
  const hasCustom = parts.some(part => part.type === 'custom');
  const lists = parts.filter(({ type }) => type === 'list' || type === 'table');
  const inputs = new Set();
  for (const { id } of parts) {
    if (!id) continue;
    if (inputs.has(id)) throw new Error(`Duplicate preset input "${id}".`);
    inputs.add(id);
  }

  function lookup(id) {
    const call = calls.find(call => call.id === id);
    if (!call) throw new Error(`Unknown preset call "${id}".`);
    if (!hasCustom && !parts.some(part => part.call === id || part.onSelect === id)) {
      throw new Error(`Call "${id}" needs a button, search, onSelect or custom trigger.`);
    }
    return call;
  }

  function checkField(label, path, fallback) {
    if (!lists.length && !(hasCustom && (query || queries))) {
      throw new Error(`Preset "${label}" needs a list, table or custom query picker to select a record.`);
    }
    if (fallback === undefined && rows.length && rows.every(row => readPointer(row.record, path) === undefined)) {
      throw new Error(`Preset "${label}" has no field at path "${path}".`);
    }
  }

  function checkBindings(refs, label, call) {
    for (const ref of Object.values(refs ?? {})) {
      if (call && [ref.result, ref.receipt, ref.submitted].includes(call.id)) {
        throw new Error(`Call "${call.id}" cannot reference itself.`);
      }
      if (ref.input && !inputs.has(ref.input)) throw new Error(`Unknown preset input "${ref.input}".`);
      if (ref.selected !== undefined) checkField(label, ref.selected, ref.fallback);
      if (ref.result) lookup(ref.result);
      if (ref.receipt && !lookup(ref.receipt).receipt) throw new Error(`Call "${ref.receipt}" has no receipt binding.`);
      if (ref.submitted && !Object.hasOwn(lookup(ref.submitted).inputArgs ?? {}, ref.name)) {
        throw new Error(`Call "${ref.submitted}" has no input "${ref.name}".`);
      }
    }
  }

  for (const call of calls) checkBindings(call.inputArgs, call.id, call);
  for (const list of lists) {
    if (list.from ? query || queries : !query && !queries) {
      throw new Error('Use list or table "from" for call results, or query/queries for initial records.');
    }
    if (list.path !== undefined && !list.from) throw new Error('A list or table path requires "from".');
    if (list.from !== lists[0].from || list.path !== lists[0].path || list.onSelect !== lists[0].onSelect) {
      throw new Error('Lists and tables share selection. Use the same from, path and onSelect.');
    }
  }
  for (const part of parts) {
    const label = part.label ?? part.type;
    if (part.call) lookup(part.call);
    const read = part.type === 'search' ? part.call : part.onSelect;
    if (read && lookup(read).access !== 'read') throw new Error(`Call "${read}" must be a read. Use a button for writes.`);
    checkBindings(part.quote, label);
    if (part.bind) checkBindings([part.bind], label);
    if ((part.bind || part.value !== undefined) && (part.from || part.quote)) {
      throw new Error('Use path with from or quote.');
    }
    if (part.from) {
      lookup(part.from);
      continue;
    }
    for (const field of part.fields ?? []) checkField(field.label, field.path);
    if (part.path !== undefined) checkField(label, part.path);
  }
}

export async function previewWorkbench(workbench, sources) {
  if (workbench.custom) await validateCustom(workbench.custom);
  if (workbench.preset) {
    for (const part of components(workbench.preset)) {
      if (part.type === 'custom') await validateCustom(part);
    }
  }
  for (const binding of [...(workbench.reads ?? []), ...(workbench.calls ?? [])]) {
    const validateArgs = await sources.previewArgsValidator(binding.access ?? 'read', binding);
    const validation = validateArgs(binding.args ?? {});
    if (!validation.valid) {
      const label = binding.access ? 'Call' : 'Read';
      throw new Error(`${label} "${binding.id}" has invalid arguments. ${validation.errorMessage}`);
    }
  }
  const table = await readTable(workbench, sources);
  if (workbench.preset) validatePreset(workbench, table.rows);
  for (const column of table.columns) {
    if (table.rows.length && table.rows.every(row => readPointer(row.record, column.path) === undefined)) {
      throw new Error(`Column "${column.label}" has no field at path "${column.path}".`);
    }
  }
  for (const { label, path } of table.filters ?? []) {
    if (table.rows.length && table.rows.every(row => typeof readPointer(row.record, path) !== 'string')) {
      throw new Error(`Filter "${label}" has no text field at path "${path}".`);
    }
  }
  for (const action of workbench.actions ?? []) {
    if (action.inputArgs && !workbench.custom) throw new Error(`Action "${action.label}" inputArgs require a custom view.`);
    const validateArgs = await sources.previewArgsValidator('write', action);
    for (const row of table.rows.length ? table.rows : [null]) {
      const validation = validateArgs(row ? reviewAction(action, row).args : action.args ?? {});
      if (!validation.valid) {
        const location = row ? ` for row "${row.key}"` : '';
        throw new Error(`Action "${action.label}" has invalid arguments${location}. ${validation.errorMessage}`);
      }
    }
  }
  return { ...table, rows: publicRows(table) };
}

const callRequest = z.strictObject({
  id: identifier,
  inputs: z.record(z.string(), z.unknown()),
  raw: z.boolean().optional(),
  review: z.unknown().optional(),
});

export async function runCall(workbench, type, request, sources) {
  const { id, inputs, raw, review } = callRequest.parse(request);
  const declarations = type === 'call' ? workbench?.calls : workbench?.reads;
  const binding = declarations?.find(binding => binding.id === id);
  if (!binding) throw new Error('工作台未声明此调用。');
  const target = reviewCall(binding, inputs);
  if (!isDeepStrictEqual(review, target)) {
    throw new Error(review ? '写入目标或参数已更改。请重新打开工作台核对。' : '请先在工作台核对并确认写入。');
  }
  if (!target) return sources.read(binding, inputs, raw);
  const result = await sources.write(target, raw);
  if (result.status === 'no-reply') throw missingReceipt();
  return result.value ?? null;
}

const actionRequest = z.strictObject({ review: z.unknown(), inputs: z.record(z.string(), z.string()) });

export async function runRowAction(workbench, action, rowKey, sources, request = null) {
  const { rows } = await readTable(workbench, sources);
  const row = rows.find(({ key }) => key === rowKey);
  if (!row) return { status: 'missing-row' };
  if (request === null && workbench.custom) {
    throw new Error('请先在工作台核对并确认操作。');
  }
  const { review, inputs } = request === null ? {} : actionRequest.parse(JSON.parse(request));
  const current = reviewAction(action, row, inputs);
  if (request !== null && !isDeepStrictEqual(review, current.review)) return { status: 'changed' };
  const result = await sources.write({ ...action, args: current.args });
  if (result.status === 'no-reply') return result;
  if (action.feedback) {
    const rule = action.feedback.find(({ when }) => matches(result.value, when));
    if (!rule) return { status: 'unconfirmed' };
    const url = rule.resultUrlPath === undefined ? null : webUrl(readPointer(result.value, rule.resultUrlPath));
    return { status: 'feedback', message: rule.message, url };
  }
  const url = webUrl(readPointer(result.value, action.resultUrlPath));
  return url ? { status: 'success', url } : { status: 'unknown' };
}

function normalizeSavedSources(workbench) {
  if (!workbench || typeof workbench !== 'object') return workbench;
  const withSource = entry => entry && typeof entry === 'object'
    ? { ...entry, source: normalizeSavedSource(entry.source) }
    : entry;
  const { query, queries, actions } = workbench;
  return {
    ...workbench,
    ...(query !== undefined && { query: withSource(query) }),
    ...(Array.isArray(queries) && { queries: queries.map(withSource) }),
    ...(Array.isArray(actions) && { actions: actions.map(withSource) }),
  };
}

export function createWorkbenchStore(dataDir) {
  const directory = join(dataDir, 'workbenches');
  const filename = id => join(directory, id + '.json');

  async function get(id) {
    try {
      return workbenchSchema.parse(normalizeSavedSources(JSON.parse(await readFile(filename(id), 'utf8'))));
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
