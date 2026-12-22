import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { assertInvalidWorkbench, call, copySelection, startRunner, startSource } from './helpers.js';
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

async function store(t, failure) {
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
      return failure ?? {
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

async function docs(t, beforeSearch) {
  const fail = new Set();
  const error = { isError: true, content: [{ type: 'text', text: '暂不可用' }] };
  const requests = [];
  const annotations = { readOnlyHint: true };
  const url = await startSource(t, mcp => {
    mcp.registerTool('search_openai_docs', {
      annotations, inputSchema: { query: z.string(), limit: z.number() },
    }, async args => {
      requests.push(args);
      await beforeSearch?.(args.query);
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
    assert.equal(find('.bench-list small').textContent, page.url);
  }
});

test('a newer search replaces a pending one', async t => {
  const first = Promise.withResolvers();
  const { client, requests, searchPreset } = await docs(t, query => query === 'MCP' && first.promise);
  const find = await save(t, client, searchPreset);
  try {
    find('input').value = 'MCP';
    find('button').click();
    await t.waitFor(() => assert.equal(requests[0].query, 'MCP'));
    find('input').value = 'structured';
    find('button').click();
    await t.waitFor(() => assert.ok(find('.bench-list button:only-child')));
  } finally {
    first.resolve();
  }
  find('.bench-list button').click();
  await t.waitFor(() => assert.equal(find('.bench-text').textContent, '# Structured Outputs'));
});

test('an independent button can submit an empty search input', async t => {
  const { client, requests, searchPreset } = await docs(t);
  searchPreset.calls.push({ ...searchPreset.calls[0], id: 'all' });
  searchPreset.preset.children.push({ type: 'button', label: '显示全部', call: 'all' });
  const find = await save(t, client, searchPreset);
  find('[data-component=button] button').click();
  await t.waitFor(() => assert.deepEqual(requests, [{ query: '', limit: 5 }]));
});

async function searchDocs(t, client, searchPreset, first = '.bench-list button') {
  const find = await save(t, client, searchPreset);
  find('input').value = 'MCP';
  find('button').click();
  await t.waitFor(() => assert.ok(find(first)));
  return find;
}

test('a custom summary follows preset inputs, submitted values, results and read errors', async t => {
  const { client, requests, fail, searchPreset } = await docs(t);
  searchPreset.preset.children.push({
    type: 'custom', html: '<output></output>',
    js: `bench.subscribe(({ inputs, results }) => {
      const detail = results.detail;
      document.querySelector('output').textContent = [
        inputs.query, results.search?.inputs.query, results.search?.value?.hits.length,
        detail?.error?.message ?? detail?.value,
      ].join(' · ');
    });`,
  });
  const find = await searchDocs(t, client, searchPreset);
  const summary = () => find('iframe').contentDocument.querySelector('output').textContent;
  const input = find('input');
  input.value = 'HTTP';
  input.dispatchEvent(new input.ownerDocument.defaultView.Event('input'));
  await t.waitFor(() => assert.match(summary(), /HTTP · MCP · 2/));
  assert.equal(requests.length, 1);
  fail.add('detail');
  const first = find('.bench-list button');
  first.click();
  await t.waitFor(() => assert.match(summary(), /暂不可用/));
  first.click();
  await t.waitFor(() => assert.match(summary(), /Use <HTTP> to connect/));
});

test('users can clear the selected chapter without repeating a search or losing results', async t => {
  const { client, requests, searchPreset } = await docs(t);
  const find = await searchDocs(t, client, searchPreset);
  find('.bench-list button').click();
  await t.waitFor(() => assert.match(find('.bench-text').textContent, /HTTP/));
  const clear = find('input').ownerDocument.querySelector('#clear');
  assert.equal(clear.hidden, false);
  clear.click();
  assert.equal(clear.hidden, true);
  assert.equal(find('.bench-list [aria-pressed=true]'), null);
  assert.match(find('.bench-list').textContent, /Transport.*Structured/);
  assert.equal(find('.bench-text').textContent, '');
  assert.equal(requests.length, 2);
});

test('manually loaded text clears when selecting another result or starting a new search', async t => {
  const { client, searchPreset } = await docs(t);
  const [list, details] = searchPreset.preset.children[1].children;
  details.children.unshift({ type: 'button', label: '读取', call: list.onSelect });
  delete list.onSelect;
  const find = await searchDocs(t, client, searchPreset);
  const read = find('[data-component=button] button');
  find('.bench-list button').click();
  read.click();
  await t.waitFor(() => assert.match(find('.bench-text').textContent, /HTTP/));
  find('.bench-list button:last-child').click();
  assert.equal(find('.bench-text').textContent, '');
  read.click();
  await t.waitFor(() => assert.match(find('.bench-text').textContent, /Structured/));
  find('button').click();
  assert.equal(find('.bench-text').textContent, '');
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

test('the selected table radio retries a failed read', async t => {
  const { client, fail, searchPreset } = await docs(t);
  searchPreset.preset.children[1].children[0].type = 'table';
  const find = await searchDocs(t, client, searchPreset, 'tbody input');
  fail.add('detail');
  const first = find('tbody input');
  first.click();
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /暂不可用/));
  assert.ok(first.checked);
  first.click();
  await t.waitFor(() => assert.match(find('.bench-text').textContent, /HTTP/));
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

test('a partial failure shows the raw receipt without enabling calls that depend on success', async t => {
  const { client } = await store(t, {
    isError: true, content: [{ type: 'text', text: '部分商品缺货' }],
    structuredContent: { completed: [12], rejected: [15] },
  });
  const reserve = { id: 'reserve', source: 'store', tool: 'reserve', access: 'write', raw: true };
  const find = await save(t, client, {
    id: 'partial', title: '预留库存',
    calls: [
      { ...reserve, args: { units: 27 } },
      { ...reserve, id: 'retry', inputArgs: { units: { result: 'reserve', path: '/structuredContent/rejected/0' } } },
    ],
    preset: { type: 'stack', children: [
      { type: 'button', label: '预留', call: 'reserve' },
      { type: 'detail', from: 'reserve', fields: [
        { label: '已完成', path: '/structuredContent/completed' },
        { label: '已拒绝', path: '/structuredContent/rejected' },
      ] },
      { type: 'button', label: '重试', call: 'retry' },
    ] },
  });
  const submit = find('button');
  submit.click();
  submit.ownerDocument.querySelector('dialog [type=submit]').click();
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /调用失败.*部分商品缺货/));
  assert.match(find('dl').textContent, /已完成.*12.*已拒绝.*15/);
  assert.ok(find('[data-component=button]:last-child button').disabled);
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
    await assertInvalidWorkbench(client, workbench, expected);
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

test('custom selection loads the same chapter and clears it when a filter hides the record', async t => {
  const { client, searchPreset, requests } = await docs(t);
  searchPreset.preset.children.push({
    type: 'custom', html: '<button>第一章</button><button>第二章</button>',
    js: `bench.subscribe(({ baseRows }) => {
      if (!baseRows.length) return;
      document.querySelector('button').onclick = () => bench.select(baseRows[0].key);
      document.querySelector('button + button').onclick = () => bench.filter([baseRows[1].key]);
    });`,
  });
  const find = await searchDocs(t, client, searchPreset);
  const [first, second] = find('iframe').contentDocument.querySelectorAll('button');
  first.click();
  await t.waitFor(() => assert.equal(find('.bench-text').textContent, 'Use <HTTP> to connect.'));
  assert.match(find('.bench-list [aria-pressed=true]').textContent, /Transport/);
  second.click();
  await t.waitFor(() => assert.equal(find('.bench-text').textContent, ''));
  assert.match(find('.bench-list button:only-child').textContent, /Structured/);
  assert.equal(requests.length, 2);
});

test('an undeclared call is reported next to the component that requested it', async t => {
  const { client, requests } = await store(t);
  const draft = structuredClone(lookup);
  draft.preset.children.push({
    type: 'custom', label: '快捷查询', html: '<button>查询</button>',
    js: "document.querySelector('button').onclick = () => bench.call('stck')",
  });
  const find = await save(t, client, draft);
  const frame = find('iframe').contentDocument;
  await t.waitFor(() => assert.ok(frame.querySelector('button')));
  frame.querySelector('button').click();
  const alert = find('[data-component=custom] [role=alert]');
  await t.waitFor(() => assert.equal(alert.hidden, false));
  assert.match(alert.textContent, /快捷查询.*未声明.*stck/);
  assert.deepEqual(requests, []);
});

test('a custom button updates text and typed options, then runs a declared call bound to those inputs', async t => {
  const { client, requests } = await store(t);
  const draft = structuredClone(lookup);
  draft.preset.children[2] = {
    type: 'custom', html: '<button>查二号仓</button><output></output>',
    js: `document.querySelector('button').onclick = () => {
      bench.setInput('item', '螺丝');
      bench.setInput('location', 2);
      bench.call('stock');
    };
    bench.subscribe(({ results }) => {
      document.querySelector('output').textContent = results.stock?.inputs.item ?? '';
    });`,
  };
  const find = await save(t, client, draft);
  const frame = find('iframe').contentDocument;
  await t.waitFor(() => assert.ok(frame.querySelector('button')));
  frame.querySelector('button').click();
  await t.waitFor(() => assert.equal(find('.bench-text').textContent, '23'));
  assert.equal(find('input').value, '螺丝');
  assert.equal(find('select').selectedIndex, 1);
  assert.equal(frame.querySelector('output').textContent, '螺丝');
  assert.deepEqual(requests, [{ item: '螺丝', location: 2 }]);
});
