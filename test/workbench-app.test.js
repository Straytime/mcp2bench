import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { JSDOM, VirtualConsole } from 'jsdom';
import { call, startRunner, startSource } from './helpers.js';
import { loadCustomFrame, openCustomPage } from './custom-page.js';

test('the MCP App opens an existing workbench with current rows and their stable identities', { timeout: 5000 }, async t => {
  let records = [
    { id: 'build-a', repository: 'org/backend', branch: 'main', url: 'https://example.test/runs/1', status: 'failed' },
    { id: 'build-b', repository: 'org/frontend', branch: 'release', url: 'https://example.test/runs/2', status: 'failed' },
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
  await t.test('a text-only host gets a clickable fallback without a claim that the app appeared', () => {
    assert.match(open.description, /always .*standalone URL.*clickable link/i);
    assert.match(open.description, /do not claim .*displayed/i);
    assert.ok(opened.content[0].text.includes(`](${saved.structuredContent.url})`));
  });
  const table = opened.structuredContent;
  assert.equal(table.title, '发布排查台');
  assert.equal(table.url, url + '/workbenches/release-triage');
  assert.deepEqual(table.rows.map(row => [row.key, row.cells[0], row.filterValues[0]]), [
    ['build-b', 'https://example.test/runs/2', 'release'],
    ['build-a', 'https://example.test/runs/1', 'main'],
    ['build-c', 'https://example.test/runs/3', null],
  ]);
  assert.equal((await fetch(table.url)).status, 200);

  await t.test('a mixed app shares filters and stable selections with the chart and the conversation', async t => {
    const { example, css } = (await call(client, 'get_workbench_design', {})).structuredContent;
    const id = 'build-chart';
    const saved = await call(client, 'save_workbench', { workbench: {
      ...workbench, id, custom: example.custom, query: { ...workbench.query, rowFields: { seconds: 60 } },
    } });
    assert.equal(saved.isError, undefined, saved.content[0].text);
    const result = await call(client, 'open_workbench', { id });
    const host = await openView(t, resource.contents[0].text, result);
    const { document } = host;
    const chart = host.custom;
    const status = document.querySelector('#status');
    await t.waitFor(() => assert.equal(chart.querySelectorAll('button').length, 3, status.textContent));
    assert.ok(chart.head.textContent.includes(css));
    assert.ok(document.head.textContent.includes(css));
    document.querySelector('[aria-label="选择 build-a"]').click();
    await t.waitFor(() => assert.equal(chart.querySelector('[aria-pressed=true]')?.textContent, 'main · 60 秒 · 已选中', status.textContent));
    chart.querySelector('button').click();
    await t.waitFor(() => assert.ok(document.querySelector('[aria-label="选择 build-b"]').checked, status.textContent));
    assert.equal(document.querySelector('#selection').value, 'build-b');
    host.type(document.querySelector('#question'), '这次发布怎么样？');
    document.querySelector('button[type=submit]').click();
    await t.waitFor(() => assert.ok(host.messages.length, status.textContent));
    assert.equal(host.messages[0].method, 'ui/message');
    assert.match(host.messages[0].params.content[0].text, /^这次发布怎么样？.*"rowKey":"build-b"/s);
    host.filter(document.querySelector('select'), 'main');
    await t.waitFor(() => assert.equal(chart.querySelectorAll('button').length, 1, status.textContent));
    assert.equal(chart.querySelector('button').textContent, 'main · 60 秒');
    assert.equal(chart.querySelector('[aria-pressed=true]'), null);
    assert.equal(document.querySelector('tbody input:checked'), null);
    assert.equal(document.querySelector('#selection').value, '未选中记录');
  });

  async function openFullView(t) {
    const { columns, ...definition } = workbench;
    const id = 'release-full';
    const custom = { html: '<output></output>', js: 'bench.subscribe(({ rows }) => document.querySelector("output").value = rows[0].key);' };
    const saved = await call(client, 'save_workbench', { workbench: { ...definition, id, custom } });
    assert.equal(saved.isError, undefined, saved.content[0].text);
    const result = await call(client, 'open_workbench', { id });
    return openView(t, resource.contents[0].text, result, { openLinks: {} });
  }

  await t.test('a full custom app keeps its filters and shows the URL if the host blocks opening the standalone page', async t => {
    const host = await openFullView(t);
    const { document } = host;
    assert.equal(document.querySelector('#records').hidden, true);
    host.filter(document.querySelector('select'), 'main');
    const status = document.querySelector('#status');
    await t.waitFor(() => assert.equal(host.custom.querySelector('output')?.value, 'build-a', status.textContent));
    host.linkResult = { isError: true };
    document.querySelector('#standalone').click();
    await new Promise(setImmediate);
    assert.equal(host.messages[0].method, 'ui/open-link');
    assert.equal(host.messages[0].params.url, url + '/workbenches/release-full');
    assert.ok(status.textContent.includes(host.messages[0].params.url));
  });

  await t.test('a crop overlapping the custom view is rejected and the user can point to that view instead', async t => {
    const host = await openFullView(t);
    const { document } = host;
    const custom = document.querySelector('#custom');
    const send = document.querySelector('button[type=submit]');
    custom.getBoundingClientRect = () => new document.defaultView.DOMRect(25, 60, 200, 100);
    host.filter(document.querySelector('select'), 'main');
    document.querySelector('#annotate-region').click();
    host.drag(document.querySelector('h1'), [12, 24], [60, 72]);
    assert.match(document.querySelector('#status').textContent, /自定义视图.*点选元素/);
    assert.equal(document.querySelector('#crop-preview').hidden, true);
    assert.equal(send.disabled, true);
    assert.deepEqual(host.toolCalls, []);
    document.querySelector('#annotate-element').click();
    custom.click();
    assert.match(document.querySelector('#selection').value, /自定义视图/);
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(elementReference(host.messages[0]), {
      workbench: 'release-full', type: 'custom', name: '发布排查台', filters: { branch: 'main' },
    });
  });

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

  await t.test('filtering a workbench without row keys preserves the identity of whole rows and same-value cells', async t => {
    const id = 'release-status';
    const saved = await call(client, 'save_workbench', { workbench: {
      id, title: workbench.title, query: workbench.query, filters: workbench.filters,
      columns: [{ label: '仓库', path: '/repository' }, { label: '状态', path: '/status' }],
    } });
    assert.equal(saved.isError, undefined, saved.content[0].text);
    const opened = await call(client, 'open_workbench', { id });
    const host = await openView(t, resource.contents[0].text, opened);
    const { document } = host;
    const branch = document.querySelector('select');
    const annotate = document.querySelector('#annotate-element');
    const send = document.querySelector('button[type=submit]');

    for (const value of ['main', 'release']) {
      host.filter(branch, value);
      assert.equal(document.querySelectorAll('tbody tr').length, 1);
      annotate.click();
      document.querySelector('tbody button').click();
      send.click();
      await new Promise(setImmediate);
      document.querySelector('tbody tr').cells[2].click();
      send.click();
      await new Promise(setImmediate);
      annotate.click();
    }

    const [mainRow, mainCell, releaseRow, releaseCell] = host.messages.map(elementReference);
    assert.deepEqual([mainRow.rowPosition, mainCell.rowPosition, releaseRow.rowPosition, releaseCell.rowPosition], [2, 2, 1, 1]);
    assert.deepEqual(mainRow.cells, [
      { label: '仓库', path: '/repository', value: 'org/backend' },
      { label: '状态', path: '/status', value: 'failed' },
    ]);
    assert.deepEqual(releaseRow.cells, [
      { label: '仓库', path: '/repository', value: 'org/frontend' },
      { label: '状态', path: '/status', value: 'failed' },
    ]);
    assert.deepEqual([mainCell.value, releaseCell.value], ['failed', 'failed']);
    for (const reference of [mainRow, mainCell, releaseRow, releaseCell]) assert.equal(Object.hasOwn(reference, 'rowKey'), false);
    for (const reference of [mainCell, releaseCell]) assert.equal(Object.hasOwn(reference, 'cells'), false);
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

  await t.test('a keyboard change to the selected row can be shared as an element without a note', async t => {
    const host = await openView(t, resource.contents[0].text, opened);
    const { document } = host;
    const send = document.querySelector('button[type=submit]');
    const radio = document.querySelectorAll('tbody input')[1];
    document.querySelector('#annotate-element').click();
    radio.focus();
    // JSDOM does not perform the native radio-group change for arrow keys.
    radio.checked = true;
    radio.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));

    assert.equal(document.querySelector('#selection').value, '整行 · build-a');
    assert.equal(document.querySelector('[data-annotation-selected]'), radio.closest('tr'));
    assert.equal(send.disabled, false);
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(elementReference(host.messages[0]), {
      workbench: 'release-triage', type: 'row', name: 'build-a',
      rowKey: 'build-a', source: 'github', links: ['https://example.test/runs/1'],
    });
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
    assert.deepEqual(host.context, [], 'a manually sent host message can no longer inherit the rejected selection');

    host.messageResult = {};
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.filter(({ method }) => method === 'ui/message').map(({ params }) => params.content), [
      [{ type: 'text', text: prompt }],
      [{ type: 'text', text: prompt }],
    ]);
    assert.deepEqual(host.messages.filter(({ method, params }) => method === 'ui/update-model-context' && params.content.length).map(elementReference), [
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

  await t.test('the current conversation reads the same crop the user confirmed, after a rejected send', async t => {
    const host = await openView(t, resource.contents[0].text, opened, {}, { capturePreview: true });
    host.callTool = ({ name, arguments: args }) => call(client, name, args);
    const { document } = host;
    const preview = document.querySelector('img[alt="裁剪预览"]');
    const annotate = document.querySelector('#annotate-region');
    const question = document.querySelector('#question');
    const send = document.querySelector('button[type=submit]');
    const status = document.querySelector('#status');

    assert.ok(annotate, 'the workbench offers region selection');
    assert.deepEqual(tools.find(tool => tool.name === 'stage_workbench_crop')._meta.ui.visibility, ['app']);
    annotate.click();
    host.drag(document.querySelector('tbody td'), [70, 64], [-5, 4]);
    await t.waitFor(() => assert.ok(preview.getAttribute('src'), status.textContent));
    assert.equal(preview.hidden, false);
    assert.deepEqual(host.cropSize, [60, 44]);
    const confirmed = preview.getAttribute('src');
    assert.match(confirmed, /^data:image\/png;base64,/);
    assert.deepEqual(host.toolCalls, []);
    assert.deepEqual(host.messages, []);

    const prompt = '  请描述我框选的内容。\n保留相对位置。  ';
    host.type(question, prompt);
    const stage = host.callTool;
    host.callTool = async () => ({ isError: true, content: [] });
    send.click();
    await t.waitFor(() => assert.match(status.textContent, /图片发送失败/));
    assert.equal(preview.getAttribute('src'), confirmed);
    assert.equal(question.value, prompt);
    assert.deepEqual(host.messages, []);

    host.callTool = stage;
    host.messageResult = { isError: true };
    send.click();
    await t.waitFor(() => assert.match(status.textContent, /发送失败/));
    assert.match(status.textContent, /文字和选区已保留/);
    assert.equal(preview.getAttribute('src'), confirmed);
    assert.equal(question.value, prompt);
    assert.equal(send.disabled, false);

    host.messageResult = {};
    send.click();
    await t.waitFor(() => assert.match(status.textContent, /已交给当前对话/));
    assert.equal(host.messages.length, 2);
    for (const { params } of host.messages) {
      const [{ text }] = params.content;
      assert.ok(text.startsWith(prompt + '\n\n'));
      assert.match(text, /release-triage/);
      assert.match(text, /read_workbench_crop/);
      const [reference] = text.match(/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/);
      const image = await call(client, 'read_workbench_crop', { reference });
      assert.deepEqual(image.content, [{ type: 'image', mimeType: 'image/png', data: confirmed.split(',')[1] }]);
    }
    assert.equal(question.value, '');
  });

  await t.test('a crop can be cleared or replaced and sent without a note', async t => {
    const host = await openView(t, resource.contents[0].text, opened, {}, { capturePreview: true });
    host.callTool = ({ name, arguments: args }) => call(client, name, args);
    const { document } = host;
    const preview = document.querySelector('img[alt="裁剪预览"]');
    const status = document.querySelector('#status');
    const send = document.querySelector('button[type=submit]');
    const target = document.querySelector('tbody td');
    const annotate = document.querySelector('#annotate-region');
    annotate.click();
    host.drag(target, [40, 50], [40, 50]);
    assert.equal(send.disabled, true);
    assert.equal(preview.hidden, true);

    host.drag(target, [40, 50], [80, 100]);
    await t.waitFor(() => assert.equal(preview.hidden, false, status.textContent));
    document.querySelector('#clear-selection').click();
    assert.equal(annotate.getAttribute('aria-pressed'), 'true');
    assert.equal(preview.hidden, true);
    assert.equal(send.disabled, true);

    host.drag(target, [90, 110], [45, 73]);
    await t.waitFor(() => assert.equal(preview.hidden, false, status.textContent));
    assert.deepEqual(host.cropSize, [45, 37]);
    send.click();
    await t.waitFor(() => assert.match(status.textContent, /已交给当前对话/));
    assert.match(host.messages[0].params.content[0].text, /^我框选了工作台中的区域。/);
    assert.equal(host.toolCalls.length, 1);
    document.querySelector('#cancel-annotation').click();
    assert.equal(preview.hidden, true);
    assert.equal(send.disabled, true);
    assert.equal(annotate.getAttribute('aria-pressed'), 'false');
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

  await t.test('clearing the row retries a failed context cleanup before sending text', async t => {
    const host = await openView(t, resource.contents[0].text, opened, { updateModelContext: {} });
    const question = host.document.querySelector('#question');
    const send = host.document.querySelector('button[type=submit]');
    const row = host.document.querySelector('tbody input');
    row.click();
    assert.equal(send.disabled, true);
    host.type(question, '这个构建为什么失败？');
    host.messageResult = { isError: true };
    host.clearContextResult = { isError: true };
    send.click();
    await new Promise(setImmediate);
    assert.equal(host.messages.at(-1).method, 'ui/update-model-context');
    assert.deepEqual(host.messages.at(-1).params.content, []);
    assert.match(host.context[0].text, /"rowKey":"build-b"/);

    const clear = host.document.querySelector('#clear-selection');
    assert.ok(clear, 'a selected record can be cleared');
    clear.click();
    assert.equal(row.checked, false);
    assert.equal(host.document.querySelector('#selection').value, '未选中记录');
    const prompt = '  请看整张工作台。  ';
    host.type(question, prompt);
    host.messageResult = {};
    host.clearContextResult = {};
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.at(-1).params.content, [{ type: 'text', text: prompt }]);
    assert.deepEqual(host.context, []);
  });

  await t.test('text remains available after rejection or an unanswered send', async t => {
    const host = await openView(t, resource.contents[0].text, opened, { updateModelContext: {} });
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

    host.document.querySelector('tbody input').click();
    host.messageResult = null;
    send.click();
    assert.equal(send.disabled, true);
    assert.match(status.textContent, /正在发送/);
    await host.cancelled;
    await new Promise(setImmediate);
    assert.match(status.textContent, /未收到发送确认.*文字和选区已保留.*重试前请先查看当前对话/);
    assert.match(host.context[0].text, /"rowKey":"build-b"/);
    assert.equal(question.value, prompt);
    assert.equal(send.disabled, false);

    host.messageResult = {};
    send.click();
    await new Promise(setImmediate);
    assert.deepEqual(host.messages.filter(({ method }) => method === 'ui/message').map(({ params }) => params.content), [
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

test('the App hands the selected action to the standalone page only after a click, without calling the writer', async t => {
  const writes = [];
  const source = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify([{ id: 'build-a' }, { id: 'build-b' }]) }],
    }));
    mcp.registerTool('review_build', { inputSchema: { id: z.string(), comment: z.string() } }, args => {
      writes.push(args);
      return { content: [] };
    });
  });
  const { client } = await startRunner(t, { sources: { ci: { url: source, write: ['review_build'] } } });
  const workbench = {
    id: 'build-review', title: '构建审核', rowKey: '/id', query: { source: 'ci', tool: 'list_builds' },
    columns: [{ label: '构建', path: '/id' }],
    custom: {
      html: '<textarea></textarea><button>审核</button>',
      js: `document.querySelector('button').onclick = () => bench.requestAction('review', { comment: document.querySelector('textarea').value });`,
    },
    actions: [{ id: 'review', label: '审核构建', source: 'ci', tool: 'review_build', rowArgs: { id: '/id' }, inputArgs: ['comment'], resultUrlPath: '/url' }],
  };
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { tools } = await client.listTools();
  const open = tools.find(tool => tool.name === 'open_workbench');
  const resource = await client.readResource({ uri: open._meta.ui.resourceUri });
  const result = await call(client, 'open_workbench', { id: workbench.id });
  const host = await openView(t, resource.contents[0].text, result, { openLinks: {} });
  host.callTool = ({ name, arguments: args }) => call(client, name, args);
  const { document } = host;
  const status = document.querySelector('#status');
  const review = document.querySelector('#review-action');
  await t.waitFor(() => assert.ok(host.custom.querySelector('button'), status.textContent));
  document.querySelector('[aria-label="选择 build-b"]').click();
  host.custom.querySelector('button').click();
  await t.waitFor(() => assert.equal(review.hidden, false, status.textContent));
  assert.match(review.textContent, /审核构建.*build-b/);
  assert.deepEqual(host.toolCalls, []);
  assert.deepEqual(host.messages, []);
  document.querySelector('[aria-label="选择 build-a"]').click();
  assert.equal(review.hidden, true);
  host.custom.querySelector('textarea').value = 'review-draft';
  host.custom.querySelector('button').click();
  await t.waitFor(() => assert.equal(review.hidden, false, status.textContent));
  review.click();
  await t.waitFor(() => assert.ok(host.messages.length, status.textContent));
  assert.deepEqual(tools.find(tool => tool.name === 'stage_workbench_draft')._meta.ui.visibility, ['app']);
  assert.equal(host.messages[0].method, 'ui/open-link');
  const target = host.messages[0].params.url;
  assert.ok(target.startsWith(saved.structuredContent.url + '/drafts/'));
  assert.doesNotMatch(target, /build-a|review-draft/);
  assert.equal((await fetch(target.replace('build-review', 'other-bench'))).status, 410);
  const standalone = await openCustomPage(t, target);
  const dialog = standalone.document.querySelector('dialog[open]');
  assert.ok(dialog, 'the standalone page still requires explicit confirmation');
  assert.match(dialog.textContent, /审核构建.*build-a.*review-draft/s);
  assert.equal((await fetch(target)).status, 410, 'draft references expire when opened');
  assert.deepEqual(writes, []);
});

function elementReference(message) {
  const text = message.params.content[0].text;
  return JSON.parse(text.slice(text.indexOf('工作台选区（元素引用）：') + '工作台选区（元素引用）：'.length));
}

async function openView(t, html, toolResult, hostCapabilities = {}, { capturePreview = false } = {}) {
  const { promise: initialized, resolve } = Promise.withResolvers();
  const { promise: cancelled, resolve: cancel } = Promise.withResolvers();
  let frame;
  const host = {
    messages: [],
    toolCalls: [],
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
        if (request.method === 'ui/open-link') result = host.linkResult ?? {};
        if (request.method === 'ui/update-model-context') {
          result = (message.params.content.length ? host.contextResult : host.clearContextResult) ?? {};
          if (!result.isError) host.context = message.params.content;
        }
        if (result !== null) receive({ id: request.id, result });
      }
      if (request.method === 'notifications/cancelled') cancel();
      if (request.method === 'tools/call') {
        const params = JSON.parse(JSON.stringify(request.params));
        host.toolCalls.push(params);
        host.callTool(params).then(
          result => receive({ id: request.id, result }),
          error => receive({ id: request.id, error: { code: -32603, message: error.message } }),
        );
      }
    },
    point(target) {
      target.dispatchEvent(new frame.MouseEvent('pointerover', { bubbles: true }));
    },
    press(target) {
      const event = new frame.MouseEvent('pointerdown', { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    },
    drag(target, start, end) {
      const surface = host.document.querySelector('#workbench-content');
      surface.getBoundingClientRect = () => new frame.DOMRect(10, 20, 240, 180);
      surface.setPointerCapture = () => {};
      for (const [name, element, [clientX, clientY]] of [
        ['pointerdown', target, start], ['pointermove', surface, end], ['pointerup', surface, end],
      ]) {
        const event = new frame.MouseEvent(name, { bubbles: true, cancelable: true, clientX, clientY });
        Object.defineProperty(event, 'pointerId', { value: 1 });
        element.dispatchEvent(event);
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
      window.MessageChannel = MessageChannel;
      window.ResizeObserver = class { observe() {} };
      if (capturePreview) simulateCanvas(window, host);
      const { setTimeout } = window;
      window.setTimeout = (callback, delay, ...args) =>
        setTimeout(callback, host.messageResult === null ? 0 : delay, ...args);
    },
  });
  t.after(() => dom.window.close());
  host.document = frame.document;
  await initialized;
  if (toolResult.structuredContent.custom) {
    const observer = new frame.MutationObserver(() => {
      host.custom = loadCustomFrame(t, host.document);
      observer.disconnect();
    });
    observer.observe(host.document.querySelector('#custom'), { childList: true });
  }
  receive({ method: 'ui/notifications/tool-result', params: toolResult });
  await new Promise(setImmediate);
  return host;
}

function simulateCanvas(window, host) {
  // JSDOM has no layout or rasterizer. Exercise MCP delivery using a PNG from its browser boundary.
  window.MessageChannel = class {
    port1 = { close() {} };
    port2 = { close() {}, postMessage: () => queueMicrotask(() => this.port1.onmessage()) };
  };
  window.CSSStyleDeclaration.prototype[Symbol.iterator] = Array.prototype[Symbol.iterator];
  window.CSS = { supports: () => false };
  window.Range.prototype.getBoundingClientRect = () => new window.DOMRect();
  window.Range.prototype.getClientRects = () => [];
  Object.defineProperty(window.HTMLIFrameElement.prototype, 'contentDocument', { get: () => null });
  window.HTMLImageElement.prototype.decode = async function () {
    const svg = decodeURIComponent(this.src.split(',')[1]);
    const [, width, height] = svg.match(/<svg[^>]*width="(\d+)"[^>]*height="(\d+)"/);
    Object.defineProperties(this, { naturalWidth: { value: Number(width) }, naturalHeight: { value: Number(height) } });
  };
  window.HTMLCanvasElement.prototype.getContext = () => ({
    drawImage() {}, fillRect() {}, save() {}, restore() {}, setTransform() {},
  });
  window.HTMLCanvasElement.prototype.toDataURL = function () {
    host.cropSize = [this.width, this.height];
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l7cAAAAASUVORK5CYII=';
  };
}
