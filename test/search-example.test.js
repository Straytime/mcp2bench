import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { call, copySelection, startRunner, startSource } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const chapter = {
  hierarchy: { lvl1: 'MCP', lvl2: 'Transport' },
  url: 'https://developers.openai.com/mcp/#transport', anchor: 'transport',
};
const page = {
  hierarchy: { lvl1: 'Structured Outputs', lvl2: null },
  url: 'https://developers.openai.com/structured-outputs/', anchor: null,
};
const body = '## Transport\nUse <HTTP> to connect.';

async function openSearch(t) {
  const calls = [];
  const failures = new Set();
  const unavailable = { isError: true, content: [{ type: 'text', text: '稍后再试' }] };
  const annotations = { readOnlyHint: true };
  const url = await startSource(t, mcp => {
    mcp.registerTool('search_openai_docs', {
      annotations, inputSchema: { query: z.string().min(1), limit: z.number().int().optional() },
    }, args => {
      calls.push(args);
      if (failures.delete('search')) return unavailable;
      const hits = args.query === 'empty' ? [] : [chapter, page];
      return { content: [{ type: 'text', text: JSON.stringify({ hits }) }] };
    });
    mcp.registerTool('fetch_openai_doc', {
      annotations, inputSchema: { url: z.string(), anchor: z.string().optional() },
    }, args => {
      calls.push(args);
      if (failures.delete('detail')) return unavailable;
      return { content: [{ type: 'text', text: args.anchor ? body : '# Structured Outputs' }] };
    });
  });
  const { client } = await startRunner(t, { sources: { 'openai-docs': { url } } });
  const { searchExample } = (await call(client, 'get_workbench_design')).structuredContent;
  assert.ok(searchExample);
  const saved = await call(client, 'save_workbench', { workbench: searchExample });
  assert.ok(!saved.isError, saved.content[0].text);
  const { custom, document } = await openWorkbenchPage(t, saved.structuredContent.url);
  const find = selector => custom.querySelector(selector);
  await t.waitFor(() => assert.ok(find('input')));
  return { find, calls, failures, custom, document, client };
}

test('the view must supply a declared argument even when the tool accepts it as optional', async t => {
  const { custom, calls } = await openSearch(t);
  const { bench } = custom.defaultView;
  await assert.rejects(bench.read('detail', { url: page.url }), /anchor/);
  assert.deepEqual(calls, []);
  assert.equal(await bench.read('detail', { url: page.url, anchor: '' }), '# Structured Outputs');
});

test('the guide example waits for submission and opens the chosen section as text', async t => {
  const { find, calls } = await openSearch(t);
  find('input').value = 'MCP';
  assert.deepEqual(calls, []);
  find('#search').click();
  assert.match(find('[role=status]').textContent, /正在搜索/);
  await t.waitFor(() => assert.ok(find('#results button')));
  assert.deepEqual(calls, [{ query: 'MCP', limit: 5 }]);
  const first = find('#results button');
  assert.match(first.textContent, /MCP · Transport/);
  assert.ok(first.textContent.includes(chapter.url));
  first.click();
  assert.match(find('[role=status]').textContent, /正在读取/);
  await t.waitFor(() => assert.equal(find('#detail').textContent, body));
  assert.ok(find('[role=status]').textContent.includes(find('#quote').textContent));
  assert.deepEqual(calls[1], { url: chapter.url, anchor: 'transport' });
  assert.equal(find('#title').textContent, 'MCP · Transport');
  assert.equal(find('#url').textContent, chapter.url);
});

test('copying a selected passage keeps the submitted search even after typing another one', async t => {
  const { find, custom, document, client } = await openSearch(t);
  const input = find('input');
  input.value = 'MCP';
  input.dispatchEvent(new custom.defaultView.KeyboardEvent('keydown', { key: 'Enter' }));
  await t.waitFor(() => assert.ok(find('#results button')));
  input.value = 'next';
  find('#results button').click();
  await t.waitFor(() => assert.equal(find('#detail').textContent, body));
  const node = find('#detail').firstChild;
  custom.getSelection().setBaseAndExtent(node, 13, node, node.length - 1);
  find('#quote').click();
  const preview = document.querySelector('#selection');
  await t.waitFor(() => assert.match(preview.value, /Use <HTTP> to connect/));
  assert.match(preview.value, /MCP · Transport/);
  const { read } = await copySelection(t, document, client);
  assert.deepEqual((await read()).structuredContent, {
    workbench: 'openai-docs-search', type: 'quote', text: 'Use <HTTP> to connect',
    title: 'MCP · Transport', url: chapter.url, query: 'MCP',
  });
});

test('changing results or searches clears old text and failed reads can be retried in place', async t => {
  const { find, calls, failures } = await openSearch(t);
  const submit = find('#search');
  const detail = find('#detail');
  const error = find('[role=alert]');
  assert.ok(find('h2').textContent);
  find('input').value = 'MCP 工具';
  submit.click();
  await t.waitFor(() => assert.ok(find('#results button')));
  find('#results button').click();
  await t.waitFor(() => assert.equal(detail.textContent, body));

  find('input').value = '未提交';
  failures.add('detail');
  const next = find('#results button:last-child');
  next.click();
  assert.equal(detail.textContent, '');
  assert.match(find('h2').textContent, /MCP 工具/);
  await t.waitFor(() => assert.match(error.textContent, /重试.*稍后再试/));
  assert.match(find('h2').textContent, /MCP 工具/);
  next.click();
  await t.waitFor(() => assert.equal(detail.textContent, '# Structured Outputs'));
  assert.match(find('h2').textContent, /MCP 工具/);
  assert.equal(find('#title').textContent, 'Structured Outputs');
  assert.equal(calls.at(-1).url, page.url);
  assert.equal(error.textContent, '');

  failures.add('search');
  find('input').value = 'empty';
  submit.click();
  assert.equal(find('#results button'), null);
  assert.equal(detail.textContent, '');
  await t.waitFor(() => assert.match(error.textContent, /重试.*稍后再试/));
  submit.click();
  await t.waitFor(() => assert.match(find('[role=status]').textContent, /无结果/));
  assert.match(find('h2').textContent, /empty/);
  assert.equal(error.textContent, '');
  assert.equal(find('article').hidden, true);
});
