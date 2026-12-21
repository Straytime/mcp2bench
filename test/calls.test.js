import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { call, startRunner, startSource } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const lookup = {
  id: 'lookup', source: 'store', tool: 'stock', access: 'read',
  args: { location: 'A' }, inputArgs: ['count', 'reserved', 'ids', 'size'],
};
const inputs = { count: 2, reserved: false, ids: [12, 15], size: { width: 8 } };
const workbench = {
  id: 'inventory', title: '库存', calls: [lookup],
  custom: {
    html: '<button>查询</button><output></output>',
    js: `document.querySelector('button').onclick = async () => {
      const { available } = await bench.call('lookup', ${JSON.stringify(inputs)});
      document.querySelector('output').textContent = available;
    };`,
  },
};

async function store(t) {
  const requests = [];
  const annotations = { readOnlyHint: true };
  const url = await startSource(t, mcp => {
    mcp.registerTool('stock', {
      annotations,
      inputSchema: {
        location: z.string().min(1), count: z.number().int().positive(), reserved: z.boolean(),
        ids: z.array(z.number()), size: z.object({ width: z.number() }),
      },
    }, () => ({
      structuredContent: { available: 3 },
      content: [
        { type: 'text', text: '现货', _meta: { internal: 'trace' } },
        { type: 'resource', resource: { uri: 'stock://A', text: '货架 A', _meta: { internal: 'trace' } } },
      ],
      _meta: { traceId: 'host-only' },
    }));
    mcp.registerTool('items', { annotations }, () => ({
      content: [{ type: 'text', text: '[{"id":12,"name":"螺栓"}]' }],
    }));
    mcp.registerTool('note', { annotations, inputSchema: { id: z.number().nullable() } }, ({ id }) => ({
      content: [{ type: 'text', text: id === 12 ? '需要补货' : '' }],
    }));
    mcp.registerTool('reserve', { annotations: { readOnlyHint: false } }, () => ({ content: [] }));
  }, {
    rejectCall(message) {
      if (message.method === 'tools/call') requests.push(message.params);
    },
  });
  const { client } = await startRunner(t, { sources: { store: { url, write: ['reserve'] } } });
  return { client, requests, annotations };
}

test('a host discovers a tool and saves and reopens a standalone view without running any calls', async t => {
  const { client, requests } = await store(t);
  const [source] = (await call(client, 'list_source_tools', {})).structuredContent.sources;
  assert.equal(source.tools.find(tool => tool.name === 'stock').readable, true);
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  assert.deepEqual(preview.structuredContent.rows, []);
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { id } = workbench;
  assert.deepEqual((await call(client, 'get_workbench', { id })).structuredContent.workbench, workbench);
  assert.equal((await call(client, 'open_workbench', { id })).structuredContent.url, saved.structuredContent.url);
  assert.deepEqual(requests, []);
});

async function openPage(t, client, draft = workbench) {
  const saved = await call(client, 'save_workbench', { workbench: draft });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const page = await openWorkbenchPage(t, saved.structuredContent.url);
  await t.waitFor(() => assert.ok(page.custom.querySelector('button')));
  return page;
}

test('a user can submit JSON values and see the structured result in the same custom view', async t => {
  const { client, requests } = await store(t);
  const { custom } = await openPage(t, client);
  assert.deepEqual(requests, []);
  custom.querySelector('button').click();
  await t.waitFor(() => assert.equal(custom.querySelector('output').textContent, '3'));
  assert.deepEqual(requests, [{ name: 'stock', arguments: { location: 'A', ...inputs } }]);
});

test('a table and its custom view can read JSON text and plain text without losing the selected row', async t => {
  const { client } = await store(t);
  const query = { source: 'store', tool: 'items' };
  const { document, custom } = await openPage(t, client, {
    ...workbench, query, rowKey: '/id', columns: [{ label: '商品', path: '/name' }],
    calls: [
      { id: 'items', access: 'read', ...query },
      { id: 'note', access: 'read', source: 'store', tool: 'note', inputArgs: ['id'] },
    ],
  });
  document.querySelector('tbody input').click();
  const { bench } = custom.defaultView;
  const [item] = await bench.call('items');
  assert.deepEqual(item, { id: 12, name: '螺栓' });
  assert.equal(await bench.call('note', { id: item.id }), '需要补货');
  assert.equal(await bench.call('note', { id: null }), '');
  assert.equal(document.querySelector('tbody input:checked').value, '12');
});

test('raw calls preserve all content blocks alongside structured data without protocol metadata', async t => {
  const { client } = await store(t);
  const { custom } = await openPage(t, client);
  const result = await custom.defaultView.bench.call('lookup', inputs, { raw: true });
  assert.deepEqual(result, {
    structuredContent: { available: 3 },
    content: [
      { type: 'text', text: '现货' },
      { type: 'resource', resource: { uri: 'stock://A', text: '货架 A' } },
    ],
  });
});

test('preview and save check each call against the advertised tool, permissions and argument bindings', async t => {
  const { client, requests } = await store(t);
  for (const [changes, problem] of [
    [{ tool: 'reserve' }, /reserve.*read/],
    [{ tool: 'absent' }, /absent/],
    [{ access: 'write' }, /write|read/],
    [{ args: {} }, /required property 'location'/],
    [{ args: { location: '' } }, /location/],
    [{ args: { location: 'A', typo: true } }, /typo|additional properties/],
    [{ args: { location: 'A', count: 5 } }, /inputArgs.*count/],
    [{ inputArgs: [...lookup.inputArgs, 'ids'] }, /inputArgs.*ids/],
    [{ inputArgs: [...lookup.inputArgs, 'unknown'] }, /inputArgs.*unknown/],
  ]) {
    const draft = { ...workbench, calls: [{ ...lookup, ...changes }] };
    for (const tool of ['preview_workbench_draft', 'save_workbench']) {
      const invalid = await call(client, tool, { workbench: draft });
      assert.equal(invalid.isError, true, JSON.stringify(changes));
      assert.match(invalid.content[0].text, problem);
    }
  }
  assert.deepEqual(requests, []);
});

test('calls require a custom view and unique names within the workbench', async t => {
  const { client, requests } = await store(t);
  for (const [changes, problem] of [
    [{ calls: [lookup, lookup] }, /unique/],
    [{ custom: undefined, columns: [{ label: '编号', path: '/id' }], query: { source: 'store', tool: 'stock' } }, /custom/],
  ]) {
    const invalid = await call(client, 'save_workbench', { workbench: { ...workbench, ...changes } });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, problem);
  }
  assert.deepEqual(requests, []);
});

test('only a declared call with valid inputs and current read permission reaches the source', async t => {
  const { client, requests, annotations } = await store(t);
  const { custom, document } = await openPage(t, client);
  const { bench } = custom.defaultView;
  await assert.rejects(bench.call('reserve', inputs), /未声明/);
  await assert.rejects(bench.read('lookup', inputs), /未声明/);
  await assert.rejects(bench.call('lookup'), /count/);
  await assert.rejects(bench.call('lookup', { ...inputs, location: 'B' }), /location/);
  await assert.rejects(bench.call('lookup', { ...inputs, count: '2' }), /count/);
  await assert.rejects(bench.call('lookup', { ...inputs, size: { width: false } }), /width/);
  const target = document.URL + '/call';
  const forged = await fetch(target, {
    method: 'POST', headers: { Origin: new URL(target).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'lookup', inputs, tool: 'reserve' }),
  });
  assert.equal(forged.ok, false);
  annotations.readOnlyHint = false;
  await assert.rejects(bench.call('lookup', inputs), /stock.*read/);
  assert.deepEqual(requests, []);
});
