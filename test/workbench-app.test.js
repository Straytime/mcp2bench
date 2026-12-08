import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { call, startRunner, startSource } from './helpers.js';

test('the MCP App opens an existing workbench with current rows and their stable identities', { timeout: 5000 }, async t => {
  let records = [
    { id: 'build-a', repository: 'org/backend', branch: 'main', url: 'https://example.test/runs/1' },
    { id: 'build-b', repository: 'org/frontend', branch: 'release', url: 'https://example.test/runs/2' },
    { id: 'build-c', repository: 'org/other', branch: { note: 'Not a text filter value' }, url: 'https://example.test/runs/3' },
  ];
  const source = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(records) }],
    }));
  });
  const { client, url } = await startRunner(t, { sources: { github: { url: source } } });
  const workbench = {
    id: 'release-triage', title: '发布排查台', rowKey: '/id',
    query: { source: 'github', tool: 'list_builds' },
    columns: [{ label: '构建链接', path: '/url' }],
    filters: [{ id: 'branch', label: '分支', path: '/branch' }, { id: 'repository', label: '仓库', path: '/repository' }],
  };
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  records = [records[1], records[0], records[2]];

  const { tools } = await client.listTools();
  const open = tools.find(tool => tool.name === 'open_workbench');
  assert.ok(open, 'the host can discover the open_workbench MCP App tool');
  const resource = await client.readResource({ uri: open._meta.ui.resourceUri });
  assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(resource.contents[0].text, /交给 Agent/);

  const opened = await call(client, 'open_workbench', { id: workbench.id });
  assert.equal(opened.isError, undefined, opened.content[0].text);
  const table = opened.structuredContent;
  assert.equal(table.title, '发布排查台');
  assert.equal(table.url, url + '/workbenches/release-triage');
  assert.deepEqual(table.rows.map(row => [row.key, row.cells[0], row.filterValues[0]]), [
    ['build-b', 'https://example.test/runs/2', 'release'],
    ['build-a', 'https://example.test/runs/1', 'main'],
    ['build-c', 'https://example.test/runs/3', null],
  ]);
  assert.equal((await fetch(table.url)).status, 200);

  await t.test('filtering and switching rows keeps questions bound to the chosen record, including after a send failure', async t => {
    const host = await openView(t, resource.contents[0].text, opened);
    const [branch, repository] = host.document.querySelectorAll('select');
    const visible = () => [...host.document.querySelectorAll('tbody input')];
    const question = host.document.querySelector('#question');
    const send = host.document.querySelector('button[type=submit]');
    const selection = host.document.querySelector('#selection');
    const status = host.document.querySelector('#status');
    const prompt = '这条失败在哪一步？';

    host.filter(branch, 'main');
    assert.equal(visible().length, 1);
    visible()[0].click();
    assert.equal(selection.value, 'build-a');
    host.filter(repository, 'org/frontend');
    assert.equal(visible().length, 0);
    assert.equal(selection.value, '未选中记录');
    host.filter(branch, '');
    assert.equal(visible().length, 1);
    assert.equal(host.document.querySelector('tbody a'), null);
    visible()[0].click();
    assert.equal(selection.value, 'build-b');

    host.type(question, prompt);
    host.messageResult = { isError: true };
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages[0].params.content, [{ type: 'text', text: `${prompt}\n\n工作台选区（记录引用）：{"workbench":"release-triage","rowKey":"build-b","source":"github","links":["https://example.test/runs/2"]}` }]);
    assert.match(status.textContent, /发送失败/);
    assert.equal(question.value, prompt);
    assert.equal(selection.value, 'build-b');
    assert.equal(visible()[0].checked, true);
    assert.equal(send.disabled, false);

    host.filter(repository, 'org/backend');
    visible()[0].click();
    host.messageResult = {};
    send.click();
    await new Promise(setImmediate);
    assert.equal(host.messages.length, 2);
    assert.match(host.messages[1].params.content[0].text, /"rowKey":"build-a"/);
    assert.doesNotMatch(host.messages[1].params.content[0].text, /build-b|runs\/2/);
    assert.equal(question.value, '');
    assert.equal(selection.value, 'build-a');
    assert.match(status.textContent, /已交给当前对话/);
  });

  await t.test('a host with separate context receives the original question verbatim', async t => {
    const host = await openView(t, resource.contents[0].text, opened, { updateModelContext: {} });
    host.document.querySelector('tbody input').click();
    const prompt = '  这条失败在哪一步？  ';
    host.type(host.document.querySelector('#question'), prompt);
    host.document.querySelector('button[type=submit]').click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.map(({ method }) => method), ['ui/update-model-context', 'ui/message']);
    assert.match(host.messages[0].params.content[0].text, /"rowKey":"build-b"/);
    assert.equal(host.messages[1].params.content[0].text, prompt);
  });
});

async function openView(t, html, toolResult, hostCapabilities = {}) {
  const { promise: initialized, resolve } = Promise.withResolvers();
  let frame;
  const host = {
    messages: [],
    messageResult: {},
    postMessage(request) {
      if (request.method === 'ui/notifications/initialized') resolve();
      if (request.method === 'ui/initialize') {
        receive({ id: request.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'test', version: '1' }, hostCapabilities, hostContext: {} } });
      }
      if (['ui/update-model-context', 'ui/message'].includes(request.method)) {
        host.messages.push(JSON.parse(JSON.stringify(request)));
        receive({ id: request.id, result: request.method === 'ui/message' ? host.messageResult : {} });
      }
    },
    filter(select, value) {
      select.value = value;
      select.dispatchEvent(new frame.Event('change'));
    },
    type(input, value) {
      input.value = value;
      input.dispatchEvent(new frame.Event('input'));
    },
  };
  function receive(message) {
    queueMicrotask(() => frame.dispatchEvent(new frame.MessageEvent('message', { source: host, data: { jsonrpc: '2.0', ...message } })));
  }

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      frame = window;
      Object.defineProperty(window, 'parent', { value: host });
      window.ResizeObserver = class { observe() {} };
    },
  });
  t.after(() => dom.window.close());
  host.document = frame.document;
  await initialized;
  receive({ method: 'ui/notifications/tool-result', params: toolResult });
  await new Promise(setImmediate);
  return host;
}
