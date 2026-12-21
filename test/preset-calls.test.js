import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { searchPreset } from '../src/search-preset.js';
import { call, startRunner, startSource } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

async function save(t, client, workbench) {
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { document } = await openWorkbenchPage(t, saved.structuredContent.url);
  return selector => document.querySelector('#preset ' + selector);
}

const lookup = {
  id: 'lookup', title: '查询库存',
  calls: [{
    id: 'stock', source: 'store', tool: 'lookup', access: 'read',
    inputArgs: { item: { input: 'item' }, location: { input: 'location' } },
  }],
  preset: { type: 'row', children: [
    { type: 'input', id: 'item', label: '商品' },
    { type: 'select', id: 'location', label: '仓库', options: [{ label: '一号仓', value: 1 }, { label: '二号仓', value: 2 }] },
    { type: 'button', label: '查询', call: 'stock' },
    { type: 'text', label: '库存', from: 'stock', path: '/available' },
  ] },
};

async function store(t) {
  const requests = [];
  const url = await startSource(t, mcp => {
    mcp.registerTool('lookup', {
      annotations: { readOnlyHint: true },
      inputSchema: { item: z.string(), location: z.number() },
    }, args => {
      requests.push(args);
      return { structuredContent: { available: 23 }, content: [] };
    });
  });
  const { client } = await startRunner(t, { sources: { store: { url } } });
  return { client, requests };
}

test('preset inputs and typed selections drive a declared call only on submission', async t => {
  const { client, requests } = await store(t);
  const find = await save(t, client, lookup);
  find('input').value = '螺母';
  find('select').selectedIndex = 1;
  assert.deepEqual(requests, []);
  find('button').click();
  await t.waitFor(() => assert.equal(find('.bench-text').textContent, '23'));
  assert.deepEqual(requests, [{ item: '螺母', location: 2 }]);
});

const chapter = {
  hierarchy: { lvl1: 'MCP', lvl2: 'Transport' },
  url: 'https://developers.openai.com/mcp/#transport', anchor: 'transport',
};
const page = {
  hierarchy: { lvl1: 'Structured Outputs', lvl2: null },
  url: 'https://developers.openai.com/structured-outputs/', anchor: null,
};

async function docs(t) {
  const requests = [];
  const annotations = { readOnlyHint: true };
  const url = await startSource(t, mcp => {
    mcp.registerTool('search_openai_docs', {
      annotations, inputSchema: { query: z.string(), limit: z.number() },
    }, args => {
      requests.push(args);
      const hits = args.query === 'MCP' ? [chapter, page] : [page];
      return { content: [{ type: 'text', text: JSON.stringify({ hits }) }] };
    });
    mcp.registerTool('fetch_openai_doc', {
      annotations, inputSchema: { url: z.string(), anchor: z.string().optional() },
    }, args => {
      requests.push(args);
      return { content: [{ type: 'text', text: args.anchor ? 'Use <HTTP> to connect.' : '# Structured Outputs' }] };
    });
  });
  const { client } = await startRunner(t, { sources: { 'openai-docs': { url } } });
  return { client, requests };
}

test('the Docs preset searches and loads the selected chapter in split and stacked layouts', async t => {
  const { client, requests } = await docs(t);
  for (const type of ['split', 'stack']) {
    const draft = structuredClone(searchPreset);
    draft.preset.children[1].type = type;
    const find = await save(t, client, draft);
    const input = find('input[type=search]');
    input.value = ' MCP ';
    input.dispatchEvent(new input.ownerDocument.defaultView.KeyboardEvent('keydown', { key: 'Enter' }));
    await t.waitFor(() => assert.match(find('.bench-list').textContent, /Transport/));
    assert.deepEqual(requests.at(-1), { query: 'MCP', limit: 5 });
    find('.bench-list button').click();
    await t.waitFor(() => assert.equal(find('.bench-text').textContent, 'Use <HTTP> to connect.'));
    assert.deepEqual(requests.at(-1), { url: chapter.url, anchor: 'transport' });
    assert.equal(find('dd a').href, chapter.url);
    find('.bench-list button:last-child').click();
    await t.waitFor(() => assert.equal(find('.bench-text').textContent, '# Structured Outputs'));
    assert.deepEqual(requests.at(-1), { url: page.url, anchor: '' });
    input.value = 'structured';
    find('button').click();
    assert.equal(find('.bench-text').textContent, '');
    assert.equal(find('dd a'), null);
    await t.waitFor(() => assert.ok(find('.bench-list button:only-child')));
    assert.match(find('.bench-list button').textContent, /Structured Outputs/);
  }
});
