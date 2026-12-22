import assert from 'node:assert/strict';
import test from 'node:test';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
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

async function store(t, onReserve = () => ({
  structuredContent: { number: 73, pending: false },
  content: [{ type: 'text', text: '已预留' }],
})) {
  const requests = [];
  const annotations = { readOnlyHint: true };
  const url = await startSource(t, (mcp, dropReply) => {
    mcp.registerTool('stock', {
      annotations,
      inputSchema: z.strictObject({
        location: z.string().min(1), count: z.number().int().positive(), reserved: z.boolean(),
        ids: z.array(z.number()), size: z.object({ width: z.number() }),
      }),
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
    mcp.registerTool('reserve', {
      annotations: { readOnlyHint: false },
      inputSchema: { location: z.string(), item: z.number(), gift: z.boolean(), notes: z.array(z.string()) },
    }, () => onReserve(dropReply));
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

test('raw tool failures expose partial business results alongside the error on reads and writes', async t => {
  const failure = {
    isError: true, _meta: { trace: 'internal' }, structuredContent: { completed: [12], rejected: [15] },
    content: [
      { type: 'text', text: '部分商品缺货', _meta: { trace: 'internal' } },
      { type: 'resource', resource: { uri: 'stock://A', text: '货架 A', _meta: { trace: 'internal' } } },
    ],
  };
  const url = await startSource(t, mcp => {
    const outputSchema = { available: z.number() };
    mcp.registerTool('stock', { outputSchema, annotations: { readOnlyHint: true } }, () => failure);
    mcp.registerTool('reserve', { outputSchema }, () => failure);
  });
  const { client } = await startRunner(t, { sources: { store: { url, write: ['reserve'] } } });
  const page = await openPage(t, client, { ...workbench, calls: [
    { id: 'lookup', source: 'store', tool: 'stock', access: 'read' },
    { id: 'book', source: 'store', tool: 'reserve', access: 'write' },
  ] });
  const expected = {
    code: 'failed', message: /部分商品缺货/,
    result: {
      structuredContent: { completed: [12], rejected: [15] },
      content: [{ type: 'text', text: '部分商品缺货' }, { type: 'resource', resource: { uri: 'stock://A', text: '货架 A' } }],
    },
  };
  await assert.rejects(page.custom.defaultView.bench.call('lookup', {}, { raw: true }), expected);
  await assert.rejects(page.confirmCall('book', {}, { raw: true }), expected);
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

async function lookupWithSchema(t, inputSchema) {
  const requests = [];
  const url = await startSource(t, mcp => {
    mcp.registerTool('stock', {}, () => ({ content: [{ type: 'text', text: '现货' }] }));
    mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [{ name: 'stock', annotations: { readOnlyHint: true }, inputSchema }],
    }));
  }, {
    rejectCall(message) {
      if (message.method === 'tools/call') requests.push(message.params.arguments);
    },
  });
  const { client } = await startRunner(t, { sources: { store: { url } } });
  return { client, requests };
}

test('an open object schema accepts both fixed and dynamic arguments', async t => {
  const { client, requests } = await lookupWithSchema(t, { type: 'object' });
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  const { custom } = await openPage(t, client);
  assert.equal(await custom.defaultView.bench.call('lookup', inputs), '现货');
  assert.deepEqual(requests, [{ location: 'A', ...inputs }]);
});

test('preview checks fixed values and runtime checks alternatives that need the submitted inputs', async t => {
  const { client, requests } = await lookupWithSchema(t, {
    type: 'object', required: ['location'], additionalProperties: false,
    properties: { location: { type: 'string' }, count: { type: 'integer' }, sku: { type: 'string' } },
    anyOf: [{ required: ['count'], properties: { count: { minimum: 1 } } }, { required: ['sku'] }],
  });
  const draft = { ...workbench, calls: [{ ...lookup, inputArgs: ['count'] }] };
  const preview = await call(client, 'preview_workbench_draft', { workbench: draft });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  const { custom } = await openPage(t, client, draft);
  const { bench } = custom.defaultView;
  await assert.rejects(bench.call('lookup', { count: 0 }), /count/);
  assert.equal(await bench.call('lookup', { count: 2 }), '现货');
  assert.deepEqual(requests, [{ location: 'A', count: 2 }]);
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

const reserve = {
  id: 'book', source: 'store', tool: 'reserve', access: 'write',
  args: { location: 'A' }, inputArgs: ['item', 'gift', 'notes'],
};
const booking = {
  id: 'booking', title: '预留商品', calls: [reserve],
  custom: {
    html: '<textarea></textarea><button>预留</button><output></output>',
    js: `document.querySelector('button').onclick = async () => {
      const output = document.querySelector('output');
      output.textContent = '';
      try {
        const { number, pending } = await bench.call('book', {
          item: 12, gift: false, notes: [document.querySelector('textarea').value],
        });
        output.textContent = pending ? '等待处理' : '预留单 ' + number;
      } catch (error) {
        output.textContent = error.code;
      }
    };`,
  },
};

test('a standalone form submits only reviewed arguments and uses the receipt without leaving the page', async t => {
  const { client, requests } = await store(t);
  const preview = await call(client, 'preview_workbench_draft', { workbench: booking });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  const { document, custom } = await openPage(t, client, booking);
  const dialog = document.querySelector('dialog');
  document.querySelector('#ask-agent').click();
  document.querySelector('#question').value = '补货时间？';
  custom.querySelector('textarea').value = '明天取';
  custom.querySelector('button').click();
  await t.waitFor(() => assert.ok(dialog.open));
  const description = document.getElementById(dialog.getAttribute('aria-describedby'));
  assert.match(description?.textContent ?? '', /store.*reserve/s);
  assert.deepEqual(Array.from(dialog.querySelectorAll('dt, dd'), field => field.textContent),
    ['location', '"A"', 'item', '12', 'gift', 'false', 'notes', '["明天取"]']);
  assert.deepEqual(requests, []);
  dialog.querySelector('[type=submit]').click();
  await t.waitFor(() => assert.equal(custom.querySelector('output').textContent, '预留单 73'));
  assert.equal(dialog.open, false);
  assert.deepEqual(requests, [{
    name: 'reserve', arguments: { location: 'A', item: 12, gift: false, notes: ['明天取'] },
  }]);
  assert.equal(document.querySelector('#question').value, '补货时间？');
  assert.equal(custom.querySelector('textarea').value, '明天取');
});

test('cancelling with the button or Escape rejects the call and leaves the draft editable', async t => {
  const { client, requests } = await store(t);
  const { document, custom } = await openPage(t, client, booking);
  const dialog = document.querySelector('dialog');
  for (const draft of ['上午取', '下午取']) {
    custom.querySelector('textarea').value = draft;
    custom.querySelector('button').click();
    await t.waitFor(() => assert.ok(dialog.open));
    if (draft === '上午取') dialog.querySelector('[type=button]').click();
    else dialog.dispatchEvent(new document.defaultView.Event('cancel', { cancelable: true }));
    await t.waitFor(() => assert.equal(custom.querySelector('output').textContent, 'cancelled'));
    assert.equal(dialog.open, false);
    assert.equal(custom.querySelector('textarea').value, draft);
  }
  assert.deepEqual(requests, []);
});

const order = { item: 12, gift: true, notes: [] };

test('clearing a numeric field cannot send null or prompt a write review', async t => {
  const { client, requests } = await store(t);
  const { document, custom } = await openPage(t, client, {
    ...booking, custom: { html: '<input type="number"><button>预留</button>', js: 'void 0' },
    calls: [reserve, { id: 'note', access: 'read', source: 'store', tool: 'note', inputArgs: ['id'] }],
  });
  const { bench } = custom.defaultView;
  const field = custom.querySelector('input');
  field.value = '12';
  field.value = '';
  const problem = { code: 'failed', message: /数字/ };
  await assert.rejects(bench.call('note', { id: field.valueAsNumber }), problem);
  await assert.rejects(bench.call('book', { ...order, item: field.valueAsNumber }), problem);
  assert.equal(document.querySelector('dialog').open, false);
  assert.deepEqual(requests, []);
});

test('a tool rejection and a lost write receipt are distinguishable and never retried', async t => {
  let lost = false;
  const { client, requests } = await store(t, dropReply => {
    if (lost) {
      dropReply();
      return { content: [] };
    }
    return { isError: true, content: [{ type: 'text', text: '库存不足' }] };
  });
  const page = await openPage(t, client, booking);
  await assert.rejects(page.confirmCall('book', order), { code: 'failed', message: /库存不足/ });
  assert.equal(requests.length, 1);
  lost = true;
  await assert.rejects(page.confirmCall('book', order), { code: 'no-reply', message: /先到源系统核对/ });
  assert.equal(requests.length, 2);
});

test('a direct source denying a confirmed write reports the HTTP authorization failure', async t => {
  let denied;
  const url = await startSource(t, mcp => {
    mcp.registerTool('reserve', {}, () => ({ content: [] }));
  }, { rejectCall: ({ method }) => method === 'tools/call' && denied });
  const { client } = await startRunner(t, { sources: { store: { url, write: ['reserve'] } } });
  const page = await openPage(t, client, {
    ...booking, calls: [{ id: 'book', source: 'store', tool: 'reserve', access: 'write' }],
  });
  for (denied of [401, 403]) {
    await assert.rejects(page.confirmCall('book'), { code: 'failed', message: new RegExp('HTTP ' + denied) });
  }
});

test('the same tool accepts a selected record and returns all content alongside the table', async t => {
  const { client, requests } = await store(t);
  const page = await openPage(t, client, {
    ...booking, query: { source: 'store', tool: 'items' }, rowKey: '/id', columns: [{ label: '商品', path: '/name' }],
  });
  const { custom, document } = page;
  let item;
  custom.defaultView.bench.subscribe(({ rows, selectedKey }) => {
    item = rows.find(row => row.key === selectedKey)?.record;
  });
  document.querySelector('tbody input').click();
  await t.waitFor(() => assert.equal(item?.id, 12));
  const receipt = await page.confirmCall('book', { ...order, item: item.id }, { raw: true });
  assert.deepEqual(receipt, {
    structuredContent: { number: 73, pending: false },
    content: [{ type: 'text', text: '已预留' }],
  });
  assert.deepEqual(requests.filter(request => request.name === 'reserve'),
    [{ name: 'reserve', arguments: { location: 'A', ...order } }]);
  assert.equal(document.querySelector('tbody input:checked').value, '12');
});

test('a second request cannot replace an open review and changed destinations require fresh review', async t => {
  const { client, requests } = await store(t);
  const { document, custom } = await openPage(t, client, booking);
  const { bench } = custom.defaultView;
  const receipt = bench.call('book', order);
  const dialog = document.querySelector('dialog');
  await t.waitFor(() => assert.ok(dialog.open));
  await assert.rejects(bench.call('book', { ...order, item: 99 }), /核对/);
  assert.match(dialog.textContent, /"A".*12/);
  const edited = await call(client, 'save_workbench', {
    workbench: { ...booking, calls: [{ ...reserve, args: { location: 'B' } }] },
  });
  assert.equal(edited.isError, undefined, edited.content[0].text);
  dialog.querySelector('[type=submit]').click();
  await assert.rejects(receipt, { code: 'failed', message: /已更改.*核对/ });
  assert.deepEqual(requests, []);
});

test('unreviewed or invalid writes cannot reach the tool through either call or read', async t => {
  const { client, requests } = await store(t);
  const page = await openPage(t, client, booking);
  const { bench } = page.custom.defaultView;
  await assert.rejects(bench.read('book', order), /未声明/);
  await assert.rejects(bench.call('book', { ...order, location: 'B' }), /location/);
  await assert.rejects(bench.call('book', { item: 12, notes: [] }), /gift/);
  assert.equal(page.document.querySelector('dialog').open, false);
  const target = page.document.URL + '/call';
  for (const origin of [new URL(target).origin, 'null']) {
    const response = await fetch(target, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'book', inputs: order }),
    });
    assert.equal(response.ok, false);
  }
  await assert.rejects(page.confirmCall('book', { ...order, gift: 'false' }), /gift/);
  assert.deepEqual(requests, []);
});
