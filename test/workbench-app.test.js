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
    columns: [
      { label: '构建链接', path: '/url' },
      { label: '仓库', path: '/repository' },
      { label: '分支', path: '/branch' },
      { label: '打开构建', path: '/url', type: 'link' },
    ],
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

  await t.test('a workbench without a stable row key can send the original text', async t => {
    const { rowKey, ...definition } = workbench;
    const id = 'release-overview';
    const saved = await call(client, 'save_workbench', { workbench: { ...definition, id } });
    assert.equal(saved.isError, undefined, saved.content[0].text);
    const opened = await call(client, 'open_workbench', { id });
    assert.equal(opened.isError, undefined, opened.content[0].text);
    const host = await openView(t, resource.contents[0].text, opened);
    const question = host.document.querySelector('#question');
    const send = host.document.querySelector('button[type=submit]');
    const status = host.document.querySelector('#status');
    assert.equal(question.closest('form').hidden, false);
    assert.equal(host.document.querySelector('tbody input'), null);

    host.type(question, '  \n ');
    assert.equal(send.disabled, true);
    send.click();
    assert.equal(host.messages.length, 0);

    const prompt = '  请看整张工作台。\n这周发布怎么样？  ';
    host.type(question, prompt);
    assert.equal(send.disabled, false);
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.map(({ method, params }) => ({ method, params })), [
      { method: 'ui/message', params: { role: 'user', content: [{ type: 'text', text: prompt }] } },
    ]);
    assert.equal(question.value, '');
    assert.match(status.textContent, /已交给当前对话/);

    host.document.querySelector('#annotate-element').click();
    host.document.querySelector('tbody button').click();
    assert.match(host.document.querySelector('#selection').value, /整行/);
    send.click();
    await new Promise(setImmediate);
    const reference = elementReference(host.messages[1]);
    assert.equal(reference.type, 'row');
    assert.equal(reference.source, 'github');
    assert.deepEqual(reference.links, ['https://example.test/runs/2']);
    assert.equal(Object.hasOwn(reference, 'rowKey'), false);
  });

  await t.test('the user can preview and send different fields from the same row', async t => {
    const host = await openView(t, resource.contents[0].text, opened);
    const { document } = host;
    const annotate = document.querySelector('#annotate-element');
    const selection = document.querySelector('#selection');
    const question = document.querySelector('#question');
    const send = document.querySelector('button[type=submit]');
    const [, , repository, branch] = document.querySelector('tbody tr').cells;

    repository.click();
    assert.equal(send.disabled, true);
    annotate.click();
    host.point(repository);
    assert.equal(document.querySelector('[data-annotation-hover]'), repository);
    host.point(branch);
    assert.equal(document.querySelector('[data-annotation-hover]'), branch);

    repository.click();
    assert.match(selection.value, /仓库.*org\/frontend/);
    assert.equal(send.disabled, false);
    assert.equal(host.messages.length, 0);
    send.click();
    await new Promise(setImmediate);
    assert.match(host.messages[0].params.content[0].text, /^我标注了工作台中的元素。\n\n/);
    assert.deepEqual(elementReference(host.messages[0]), {
      workbench: 'release-triage', type: 'cell', name: '仓库', value: 'org/frontend',
      column: { label: '仓库', path: '/repository' }, rowKey: 'build-b', source: 'github', links: ['https://example.test/runs/2'],
    });

    branch.click();
    assert.match(selection.value, /分支.*release/);
    host.type(question, '解释这个分支');
    send.click();
    await new Promise(setImmediate);
    assert.match(host.messages[1].params.content[0].text, /^解释这个分支\n\n/);
    assert.deepEqual(elementReference(host.messages[1]).column, { label: '分支', path: '/branch' });
    assert.equal(elementReference(host.messages[1]).rowKey, 'build-b');
  });

  await t.test('annotation can target a row, header, data link or filter and leave browsing available', async t => {
    const host = await openView(t, resource.contents[0].text, opened, { openLinks: {} });
    const { document } = host;
    const annotate = document.querySelector('#annotate-element');
    const selection = document.querySelector('#selection');
    const send = document.querySelector('button[type=submit]');
    const branch = document.querySelector('select');
    host.filter(branch, 'release');
    assert.equal(document.querySelectorAll('tbody tr').length, 1);

    annotate.click();
    const row = document.querySelector('tbody tr');
    const visibleLink = row.querySelector('a');
    host.point(row.cells[0]);
    assert.equal(document.querySelector('[data-annotation-hover]'), row);
    row.querySelector('input').click();
    assert.match(selection.value, /整行.*build-b/);
    document.querySelector('thead th:nth-child(3)').click();
    assert.equal(selection.value, '表头 · 仓库');
    visibleLink.click();
    assert.match(selection.value, /链接.*打开构建/);
    assert.equal(host.messages.length, 0);
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(elementReference(host.messages[0]), {
      workbench: 'release-triage', type: 'link', name: '打开构建', value: 'https://example.test/runs/2',
      column: { label: '打开构建', path: '/url' }, url: 'https://example.test/runs/2',
      rowKey: 'build-b', source: 'github', links: ['https://example.test/runs/2'],
    });

    assert.equal(host.press(branch).defaultPrevented, true);
    branch.click();
    assert.match(selection.value, /筛选.*分支.*release/);
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(elementReference(host.messages[1]), {
      workbench: 'release-triage', type: 'filter', name: '分支', filter: { id: 'branch', path: '/branch' }, value: 'release',
    });
    document.querySelector('#clear-selection').click();
    assert.equal(annotate.getAttribute('aria-pressed'), 'true');
    assert.equal(send.disabled, true);
    assert.equal(host.messages.length, 2);

    visibleLink.click();
    document.querySelector('#cancel-annotation').click();
    assert.equal(selection.value, '未选中记录');
    assert.equal(annotate.getAttribute('aria-pressed'), 'false');
    assert.equal(send.disabled, true);
    assert.equal(host.press(branch).defaultPrevented, false);
    visibleLink.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.slice(2).map(({ method, params }) => ({ method, params })), [
      { method: 'ui/open-link', params: { url: 'https://example.test/runs/2' } },
    ]);
    host.filter(branch, 'main');
    assert.deepEqual([...document.querySelectorAll('tbody input')].map(radio => radio.getAttribute('aria-label')), ['选择 build-a']);
  });

  await t.test('a rejected element send keeps the annotation and retries it verbatim with separate context', async t => {
    const host = await openView(t, resource.contents[0].text, opened, { updateModelContext: {} });
    const { document } = host;
    const question = document.querySelector('#question');
    const send = document.querySelector('button[type=submit]');
    const selection = document.querySelector('#selection');
    const status = document.querySelector('#status');
    const branch = document.querySelector('tbody tr').cells[3];
    const prompt = '  请解释这个分支。\n需要原文。  ';
    document.querySelector('#annotate-element').click();
    branch.click();
    host.type(question, prompt);
    host.messageResult = { isError: true };
    send.click();
    await new Promise(setImmediate);
    assert.match(status.textContent, /发送失败.*文字和选区已保留/);
    assert.equal(question.value, prompt);
    assert.equal(selection.value, '单元格 · 分支 · release');
    assert.equal(send.disabled, false);

    host.messageResult = {};
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.filter(({ method }) => method === 'ui/message').map(({ params }) => params.content), [
      [{ type: 'text', text: prompt }],
      [{ type: 'text', text: prompt }],
    ]);
    assert.deepEqual(host.messages.filter(({ method }) => method === 'ui/update-model-context').map(elementReference), [
      { workbench: 'release-triage', type: 'cell', name: '分支', value: 'release', column: { label: '分支', path: '/branch' },
        rowKey: 'build-b', source: 'github', links: ['https://example.test/runs/2'] },
      { workbench: 'release-triage', type: 'cell', name: '分支', value: 'release', column: { label: '分支', path: '/branch' },
        rowKey: 'build-b', source: 'github', links: ['https://example.test/runs/2'] },
    ]);
    assert.equal(question.value, '');
    assert.match(status.textContent, /已交给当前对话/);

    const repository = document.querySelector('tbody tr').cells[2];
    repository.click();
    host.contextResult = { isError: true };
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.context, []);
    assert.match(host.messages.at(-1).params.content[0].text, /^我标注了工作台中的元素。\n\n/);
    assert.equal(elementReference(host.messages.at(-1)).name, '仓库');
  });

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
    assert.equal(host.document.querySelector('tbody td:nth-child(2) a'), null);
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

  await t.test('clearing the row sends text without the previous record context', async t => {
    const host = await openView(t, resource.contents[0].text, opened, { updateModelContext: {} });
    const question = host.document.querySelector('#question');
    const send = host.document.querySelector('button[type=submit]');
    const row = host.document.querySelector('tbody input');
    row.click();
    assert.equal(send.disabled, true);
    host.type(question, '这个构建为什么失败？');
    host.messageResult = { isError: true };
    send.click();
    await new Promise(setImmediate);
    assert.match(host.context[0].text, /"rowKey":"build-b"/);

    const clear = host.document.querySelector('#clear-selection');
    assert.ok(clear, 'a selected record can be cleared');
    clear.click();
    assert.equal(row.checked, false);
    assert.equal(host.document.querySelector('#selection').value, '未选中记录');
    const prompt = '  请看整张工作台。  ';
    host.type(question, prompt);
    host.messageResult = {};
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.at(-1).params.content, [{ type: 'text', text: prompt }]);
    assert.deepEqual(host.context, []);
  });

  await t.test('text remains available after rejection or an unanswered send', async t => {
    const host = await openView(t, resource.contents[0].text, opened);
    const question = host.document.querySelector('#question');
    const send = host.document.querySelector('button[type=submit]');
    const status = host.document.querySelector('#status');
    const prompt = '  请总结发布情况。  ';

    host.type(question, prompt);
    host.messageResult = { isError: true };
    send.click();
    await new Promise(setImmediate);
    assert.match(status.textContent, /发送失败/);
    assert.equal(question.value, prompt);
    assert.equal(send.disabled, false);

    host.messageResult = null;
    send.click();
    assert.equal(send.disabled, true);
    assert.match(status.textContent, /正在发送/);
    await host.cancelled;
    await new Promise(setImmediate);
    assert.match(status.textContent, /未收到发送确认.*重试前请先查看当前对话/);
    assert.equal(question.value, prompt);
    assert.equal(send.disabled, false);

    host.messageResult = {};
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.map(({ params }) => params.content), [
      [{ type: 'text', text: prompt }],
      [{ type: 'text', text: prompt }],
      [{ type: 'text', text: prompt }],
    ]);
    assert.equal(question.value, '');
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

function elementReference(message) {
  const text = message.params.content[0].text;
  return JSON.parse(text.slice(text.indexOf('工作台选区（元素引用）：') + '工作台选区（元素引用）：'.length));
}

async function openView(t, html, toolResult, hostCapabilities = {}) {
  const { promise: initialized, resolve } = Promise.withResolvers();
  const { promise: cancelled, resolve: cancel } = Promise.withResolvers();
  let frame;
  const host = {
    messages: [],
    cancelled,
    messageResult: {},
    postMessage(request) {
      if (request.method === 'ui/notifications/initialized') resolve();
      if (request.method === 'ui/initialize') {
        receive({ id: request.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'test', version: '1' }, hostCapabilities, hostContext: {} } });
      }
      if (['ui/update-model-context', 'ui/message', 'ui/open-link'].includes(request.method)) {
        const message = JSON.parse(JSON.stringify(request));
        host.messages.push(message);
        let result = {};
        if (request.method === 'ui/message') result = host.messageResult;
        if (request.method === 'ui/update-model-context') {
          result = message.params.content.length ? host.contextResult ?? {} : {};
          if (!result.isError) host.context = message.params.content;
        }
        if (result !== null) receive({ id: request.id, result });
      }
      if (request.method === 'notifications/cancelled') cancel();
    },
    point(target) {
      target.dispatchEvent(new frame.MouseEvent('pointerover', { bubbles: true }));
    },
    press(target) {
      const event = new frame.MouseEvent('pointerdown', { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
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
      const { setTimeout } = window;
      window.setTimeout = (callback, delay, ...args) =>
        setTimeout(callback, host.messageResult === null ? 0 : delay, ...args);
    },
  });
  t.after(() => dom.window.close());
  host.document = frame.document;
  await initialized;
  receive({ method: 'ui/notifications/tool-result', params: toolResult });
  await new Promise(setImmediate);
  return host;
}
