import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { call, copySelection, startRunner, startSource } from './helpers.js';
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
    mcp.registerTool('reserve', {
      inputSchema: { units: z.number() },
    }, args => {
      requests.push(args);
      return {
        structuredContent: { accepted: false, url: 'https://example.com/check' },
        content: [{ type: 'text', text: '超出预留限额' }],
      };
    });
  });
  const { client } = await startRunner(t, { sources: { store: { url, write: ['reserve'] } } });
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
  const fail = new Set();
  const error = { isError: true, content: [{ type: 'text', text: '暂不可用' }] };
  const requests = [];
  const annotations = { readOnlyHint: true };
  const url = await startSource(t, mcp => {
    mcp.registerTool('search_openai_docs', {
      annotations, inputSchema: { query: z.string(), limit: z.number() },
    }, args => {
      requests.push(args);
      if (fail.delete('search')) return error;
      const hits = args.query === 'MCP' ? [chapter, page] : args.query === 'empty' ? [] : [page];
      return { content: [{ type: 'text', text: JSON.stringify({ hits }) }] };
    });
    mcp.registerTool('fetch_openai_doc', {
      annotations, inputSchema: { url: z.string(), anchor: z.string().optional() },
    }, args => {
      requests.push(args);
      if (fail.delete('detail')) return error;
      return { content: [{ type: 'text', text: args.anchor ? 'Use <HTTP> to connect.' : '# Structured Outputs' }] };
    });
  });
  const { client } = await startRunner(t, { sources: { 'openai-docs': { url } } });
  const { searchPreset } = (await call(client, 'get_workbench_design')).structuredContent;
  assert.ok(searchPreset, 'The guide should include searchPreset');
  return { client, requests, fail, searchPreset };
}

test('the Docs preset searches and loads the selected chapter in split and stacked layouts', async t => {
  const { client, requests, searchPreset } = await docs(t);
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

test('search and chapter failures clear earlier content, allow a retry, and differ from an empty result', async t => {
  const { client, fail, searchPreset } = await docs(t);
  const find = await save(t, client, searchPreset);
  const input = find('input');
  const submit = find('button');
  input.value = 'MCP';
  submit.click();
  assert.match(find('[role=status]').textContent, /正在搜索/);
  await t.waitFor(() => assert.ok(find('.bench-list button')));
  const first = find('.bench-list button');
  first.click();
  await t.waitFor(() => assert.match(find('.bench-text').textContent, /HTTP/));
  fail.add('detail');
  const second = find('.bench-list button:last-child');
  second.click();
  assert.equal(find('.bench-text').textContent, '');
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /暂不可用/));
  second.click();
  await t.waitFor(() => assert.match(find('.bench-text').textContent, /Structured/));
  fail.add('search');
  submit.click();
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /暂不可用/));
  assert.equal(find('.bench-list button'), null);
  assert.equal(find('.bench-text').textContent, '');
  input.value = 'empty';
  submit.click();
  await t.waitFor(() => assert.match(find('.bench-list').textContent, /暂无记录/));
  assert.equal(find('[role=alert]'), null);
});

test('a write uses a numeric result, asks every time, and exposes the whole receipt without inferring success', async t => {
  const { client, requests } = await store(t);
  const draft = structuredClone(lookup);
  draft.calls.push({
    id: 'reserve', access: 'write', source: 'store', tool: 'reserve', raw: true,
    inputArgs: { units: { result: 'stock', path: '/available' } },
  });
  draft.preset.children.push(
    { type: 'button', label: '预留', call: 'reserve' },
    { type: 'detail', from: 'reserve', fields: [
      { label: '状态', path: '/structuredContent/accepted' },
      { label: '原因', path: '/content/0/text' },
      { label: '详情', path: '/structuredContent/url', type: 'link' },
    ] },
  );
  const find = await save(t, client, draft);
  find('input').value = '螺母';
  find('button').click();
  await t.waitFor(() => assert.equal(find('.bench-text').textContent, '23'));
  const reserve = find('[data-component=button]:nth-child(5) button');
  const dialog = reserve.ownerDocument.querySelector('dialog');
  reserve.click();
  assert.equal(dialog.open, true);
  assert.match(dialog.textContent, /store .*reserve.*units23/s);
  dialog.querySelector('button').click();
  await t.waitFor(() => assert.match(find('[data-component=row]').textContent, /已取消/));
  assert.equal(requests.length, 1);
  reserve.click();
  assert.equal(dialog.open, true);
  dialog.querySelector('[type=submit]').click();
  await t.waitFor(() => assert.equal(find('dd a').href, 'https://example.com/check'));
  assert.deepEqual(requests[1], { units: 23 });
  assert.match(find('dl').textContent, /false.*超出预留限额/);
  assert.equal(find('input').value, '螺母');
});

test('preview and save identify broken input, selection, result and call references before execution', async t => {
  const { client, requests } = await store(t);
  for (const [change, expected] of [
    [w => { w.calls[0].inputArgs.item = { input: 'unknown' }; }, /unknown/],
    [w => { w.calls[0].inputArgs.item = { selected: '/name' }; }, /list.*table/],
    [w => { w.calls[0].inputArgs.item = { result: 'missing', path: '/name' }; }, /missing/],
    [w => { w.calls[0].inputArgs = ['item', 'location']; }, /inputArgs/],
    [w => { w.preset.children[1].id = 'item'; }, /item/],
    [w => { w.preset.children[2].call = 'bad-call'; }, /bad-call/],
    [w => { w.preset.children[3].from = 'bad-result'; }, /bad-result/],
    [w => { w.preset.children[3].quote = { query: { submitted: 'stock', name: 'bad-name' } }; }, /bad-name/],
    [w => {
      w.calls.push({ id: 'reserve', access: 'write', source: 'store', tool: 'reserve', args: { units: 1 } });
      w.preset.children.push({ type: 'list', from: 'stock', onSelect: 'reserve', fields: [{ label: '商品', path: '' }] });
    }, /reserve.*read/],
  ]) {
    const workbench = structuredClone(lookup);
    change(workbench);
    for (const tool of ['preview_workbench_draft', 'save_workbench']) {
      const result = await call(client, tool, { workbench });
      assert.equal(result.isError, true, result.content[0].text);
      assert.match(result.content[0].text, expected);
    }
  }
  assert.deepEqual(requests, []);
});

test('Docs excerpts and pointed text retain the submitted query after editing and changing results', async t => {
  const { client, requests, searchPreset } = await docs(t);
  const find = await save(t, client, searchPreset);
  const input = find('input[type=search]');
  const document = input.ownerDocument;
  input.value = 'MCP';
  find('button').click();
  await t.waitFor(() => assert.match(find('.bench-list').textContent, /Transport/));
  find('.bench-list button').click();
  await t.waitFor(() => assert.equal(find('.bench-text').textContent, 'Use <HTTP> to connect.'));
  input.value = 'structured';
  document.querySelector('#annotate-element').click();
  input.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  find('.bench-list button:last-child').click();
  assert.match(document.querySelector('#selection').value, /Structured Outputs/);
  find('.bench-text').click();
  const point = await copySelection(t, document, client);
  const info = (await point.read()).structuredContent;
  assert.equal(requests.length, 2);
  assert.equal(info.record.url, chapter.url);
  assert.equal(info.query, 'MCP');
  document.querySelector('#cancel-annotation').click();
  const node = find('.bench-text').firstChild;
  document.getSelection().setBaseAndExtent(node, 4, node, 10);
  document.querySelector('#annotate-quote').click();
  find('button').click();
  await t.waitFor(() => assert.ok(find('.bench-list button:only-child')));
  const { read } = await copySelection(t, document, client);
  assert.deepEqual((await read()).structuredContent, {
    workbench: searchPreset.id, type: 'quote', text: '<HTTP>', title: 'MCP', url: chapter.url, query: 'MCP',
  });
});
