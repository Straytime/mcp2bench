import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { call, startRunner, startSource } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const workbench = {
  id: 'catalog', title: '馆藏检索',
  reads: [{
    id: 'search', source: 'library', tool: 'find_books',
    args: { limit: 3 }, inputArgs: ['title'],
  }, {
    id: 'detail', source: 'library', tool: 'read_preface', inputArgs: ['code'],
  }],
  custom: {
    html: '<input><button>搜索</button><button id="detail"></button><output></output>',
    js: `const detail = document.querySelector('#detail');
      const output = document.querySelector('output');
      document.querySelector('button').onclick = async () => {
        try {
          const title = document.querySelector('input').value;
          const { books, total } = await bench.read('search', { title });
          detail.textContent = books[0].title + ' / ' + total;
          detail.onclick = async () => {
            output.textContent = await bench.read('detail', { code: books[0].code });
          };
        } catch (error) {
          output.textContent = error.message;
        }
      };`,
  },
};

const columns = [{ label: '书名', path: '/title' }];
const query = { source: 'library', tool: 'find_books', args: { title: '设计', limit: 2 }, resultPath: '/books' };

async function library(t) {
  const calls = [];
  const annotations = { readOnlyHint: true };
  const url = await startSource(t, mcp => {
    mcp.registerTool('find_books', {
      annotations,
      inputSchema: { title: z.string().min(2), limit: z.number().int().max(10) },
    }, ({ title }) => {
      if (title === '故障') return { isError: true, content: [{ type: 'text', text: '索引暂不可用' }] };
      return { structuredContent: { books: [{ title, code: 'BK-42' }], total: 1 }, content: [] };
    });
    mcp.registerTool('read_preface', {
      annotations: { readOnlyHint: true }, inputSchema: { code: z.string() },
    }, ({ code }) => ({ content: [{ type: 'text', text: code + ' 的序言' }] }));
    mcp.registerTool('borrow', { annotations: { readOnlyHint: false } }, () => ({ content: [] }));
  }, {
    rejectCall(message) {
      if (message.method === 'tools/call') calls.push(message.params);
    },
  });
  const { client } = await startRunner(t, { sources: { library: { url, write: ['borrow'] } } });
  return { client, calls, annotations };
}

test('a host can preview, save and reopen a custom workbench without executing its reads or script', async t => {
  const { client, calls } = await library(t);
  const draft = { ...workbench, custom: { html: '<input>', js: 'throw new Error("browser only");' } };
  const { id } = workbench;
  const preview = await call(client, 'preview_workbench_draft', { workbench: draft });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  assert.deepEqual(preview.structuredContent.rows, []);
  const saved = await call(client, 'save_workbench', { workbench: draft });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  assert.deepEqual((await call(client, 'get_workbench', { id })).structuredContent.workbench, draft);
  const opened = await call(client, 'open_workbench', { id });
  assert.equal(opened.structuredContent.url, saved.structuredContent.url);
  assert.deepEqual(opened.structuredContent.rows, []);
  assert.deepEqual(calls, []);
});

async function openPage(t, client, draft = workbench) {
  const saved = await call(client, 'save_workbench', { workbench: draft });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const page = await openWorkbenchPage(t, saved.structuredContent.url);
  await t.waitFor(() => assert.ok(page.custom.querySelector('button')));
  return page;
}

test('a custom view can search on click and read text using a field from a structured result', async t => {
  const { client, calls } = await library(t);
  const { document, custom } = await openPage(t, client);
  const input = custom.querySelector('input');
  input.value = '设计';
  assert.deepEqual(calls, []);
  const detail = custom.querySelector('#detail');
  custom.querySelector('button').click();
  await t.waitFor(() => assert.equal(detail.textContent, '设计 / 1'));
  assert.deepEqual(calls, [{ name: 'find_books', arguments: { title: '设计', limit: 3 } }]);
  detail.click();
  await t.waitFor(() => assert.equal(custom.querySelector('output').textContent, 'BK-42 的序言'));
  assert.deepEqual(calls[1], { name: 'read_preface', arguments: { code: 'BK-42' } });
  assert.doesNotMatch(document.body.textContent, /0 条记录/);
  assert.deepEqual((await call(client, 'get_workbench', { id: workbench.id })).structuredContent.workbench, workbench);
});

test('only declared read inputs that satisfy the tool schema reach the source', async t => {
  const { client, calls, annotations } = await library(t);
  const { custom } = await openPage(t, client);
  const { bench } = custom.defaultView;
  await assert.rejects(bench.read('borrow', { code: 'BK-42' }), /未声明/);
  await assert.rejects(bench.read('search', { title: '设计', limit: 5 }), /limit/);
  await assert.rejects(bench.read('search', { title: '设计', tool: 'borrow' }), /tool/);
  await assert.rejects(bench.read('search', { title: 42 }), /title/);
  await assert.rejects(bench.read('search', { title: '书' }), /title/);
  await assert.rejects(bench.read('search'), /title/);
  annotations.readOnlyHint = false;
  await assert.rejects(bench.read('search', { title: '设计' }), /find_books.*read/);
  assert.deepEqual(calls, []);
});

test('a source error reaches the view and the user can retry without reopening', async t => {
  const { client } = await library(t);
  const { custom } = await openPage(t, client);
  const input = custom.querySelector('input');
  const submit = custom.querySelector('button');
  input.value = '故障';
  submit.click();
  await t.waitFor(() => assert.match(custom.querySelector('output').textContent, /索引暂不可用/));
  input.value = '摄影';
  submit.click();
  await t.waitFor(() => assert.equal(custom.querySelector('#detail').textContent, '摄影 / 1'));
});

test('a mixed workbench keeps its live rows and returns each concurrent read to its caller', async t => {
  const { client, calls } = await library(t);
  const draft = { ...workbench, query, columns, rowKey: '/code' };
  const preview = await call(client, 'preview_workbench_draft', { workbench: draft });
  assert.deepEqual(preview.structuredContent.rows[0].cells, ['设计']);
  assert.deepEqual(calls, [{ name: 'find_books', arguments: { title: '设计', limit: 2 } }]);
  const { document, custom } = await openPage(t, client, draft);
  document.querySelector('tbody input').click();
  const { bench } = custom.defaultView;
  const [first, second] = await Promise.all([
    bench.read('detail', { code: 'A' }),
    bench.read('detail', { code: 'B' }),
  ]);
  assert.equal(first, 'A 的序言');
  assert.equal(second, 'B 的序言');
  assert.equal(document.querySelector('tbody input:checked').value, 'BK-42');
  assert.match(document.querySelector('tbody').textContent, /设计/);
});

test('preview and save check read permissions, text bindings and fixed values before any call', async t => {
  const { client, calls } = await library(t);
  const [search] = workbench.reads;
  for (const [changes, problem] of [
    [{ tool: 'borrow' }, /borrow.*read/],
    [{ tool: 'missing' }, /missing/],
    [{ args: { limit: 11 } }, /limit/],
    [{ args: {} }, /required property 'limit'/],
    [{ args: { title: '设计', limit: 3 } }, /inputArgs.*title/],
    [{ inputArgs: ['title', 'title'] }, /inputArgs.*title/],
    [{ inputArgs: ['title', 'author'] }, /inputArgs.*author/],
    [{ args: {}, inputArgs: ['title', 'limit'] }, /inputArgs.*limit/],
  ]) {
    const draft = { ...workbench, reads: [{ ...search, ...changes }] };
    for (const tool of ['preview_workbench_draft', 'save_workbench']) {
      const invalid = await call(client, tool, { workbench: draft });
      assert.equal(invalid.isError, true);
      assert.match(invalid.content[0].text, problem);
    }
  }
  assert.deepEqual(calls, []);
});

test('reads need a custom view and unique ids, and cannot supply records for table features', async t => {
  const { client, calls } = await library(t);
  const [search] = workbench.reads;
  for (const [changes, problem] of [
    [{ query, columns, custom: undefined }, /custom/],
    [{ reads: [search, search] }, /unique/],
    [{ columns }, /quer/],
    [{ filters: [{ id: 'name', label: '书名', path: '/title' }] }, /quer/],
    [{ rowKey: '/code', actions: [{
      id: 'borrow', label: '借阅', source: 'library', tool: 'borrow', rowArgs: { code: '/code' }, resultUrlPath: '/url',
    }] }, /quer/],
    [{ query }, /rowKey/],
    [{ query, queries: [query], rowKey: '/code' }, /quer/],
    [{ reads: undefined }, /quer/],
  ]) {
    const invalid = await call(client, 'save_workbench', { workbench: { ...workbench, ...changes } });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, problem);
  }
  assert.deepEqual(calls, []);
});
