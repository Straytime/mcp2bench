import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import { actionTargets, call, postAction, startRunner, startSource, stop } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

async function submit(form, values) {
  const target = new URL(form.action);
  return fetch(target, {
    method: 'POST',
    headers: { Origin: target.origin },
    body: new URLSearchParams(values),
  });
}

async function openPage(url) {
  const response = await fetch(url);
  assert.equal(response.status, 200);
  return new JSDOM(await response.text(), { url: String(url) }).window.document;
}

test('an agent resumes the same draft after the user connects a protected source on its local page', async t => {
  const token = 'fixture-private-bearer';
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify([{ id: 42, branch: 'release' }]) }],
    }));
  }, { token });
  const { client, url } = await startRunner(t);
  const requested = await call(client, 'request_source_connection', { url: sourceUrl, label: 'Build service' });
  assert.equal(requested.isError, undefined);
  const { source, status, connectionUrl } = requested.structuredContent;
  assert.equal(status, 'connection_required');
  assert.equal(new URL(connectionUrl).origin, url);
  const workbench = {
    id: 'release-builds',
    title: 'Release builds',
    query: { source, tool: 'list_builds' },
    rowKey: '/id',
    columns: [{ label: 'Branch', path: '/branch' }],
  };
  const args = { workbench };
  const pending = await call(client, 'preview_workbench_draft', args);
  assert.equal(pending.isError, true);
  assert.ok(pending.content[0].text.includes(connectionUrl));
  const form = (await openPage(connectionUrl)).querySelector('form');
  assert.ok(form.ownerDocument.body.textContent.includes(sourceUrl));
  assert.equal(form.querySelector('[name=credential]').type, 'password');

  const connected = await submit(form, { type: 'bearer', credential: token });
  assert.equal(connected.status, 200);
  const confirmation = await connected.text();
  const { document } = new JSDOM(confirmation).window;
  assert.match(document.querySelector('[role=status]')?.textContent ?? '', /已连接.*返回.*搭台/);
  assert.match(document.body.textContent, /只读.*list_builds/s);
  assert.equal(document.querySelector('[type=checkbox]'), null);
  assert.ok(!confirmation.includes(token));
  const listing = await call(client, 'list_source_tools');
  assert.ok(!JSON.stringify(listing).includes(token));
  const [ready] = listing.structuredContent.sources;
  assert.equal(ready.source, source);
  assert.equal(ready.status, 'ready');
  assert.deepEqual(ready.tools.map(tool => tool.name), ['list_builds']);
  assert.deepEqual((await call(client, 'preview_workbench_draft', args)).structuredContent.rows, [{ key: '42', cells: ['release'] }]);
  const saved = await call(client, 'save_workbench', args);
  assert.match(await (await fetch(saved.structuredContent.url)).text(), /release/);
});

test('an API key survives restart and a saved action writes only after local permission', async t => {
  const apiKey = { header: 'x-fixture-key', value: 'fixture-private-api-key' };
  const writes = [];
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify([{ id: 42, branch: 'release' }]) }],
    }));
    mcp.registerTool('mark_reviewed', { inputSchema: { id: z.number() } }, args => {
      writes.push(args);
      return { content: [{ type: 'text', text: JSON.stringify({ reviewed: true }) }] };
    });
  }, { apiKey });
  const first = await startRunner(t);
  const { source, connectionUrl } = (await call(first.client, 'request_source_connection', { url: sourceUrl })).structuredContent;
  const connection = await openPage(connectionUrl);
  const keyForm = connection.querySelector('form:has([name=credential])');
  const rejected = await submit(keyForm, { type: 'api-key', header: apiKey.header, credential: 'rejected-key' });
  assert.equal(rejected.status, 502);
  const failure = await rejected.text();
  const feedback = new JSDOM(failure).window.document.querySelector('[role=alert]').textContent;
  assert.match(feedback, /凭据.*HTTP 401.*检查.*重试/);
  assert.doesNotMatch(feedback, /Authorization rejected|https?:\/\//);
  assert.doesNotMatch(failure, /rejected-key/);
  assert.match(failure, /name="credential"/);
  assert.equal((await call(first.client, 'request_source_connection', { source })).structuredContent.status, 'connection_required');

  const accepted = await submit(keyForm, { type: 'api-key', header: apiKey.header, credential: apiKey.value });
  assert.equal(accepted.status, 200);
  const workbench = {
    id: 'review-builds',
    title: 'Build review',
    query: { source, tool: 'list_builds' },
    rowKey: '/id',
    columns: [{ label: 'Branch', path: '/branch' }],
    actions: [{
      id: 'review',
      label: 'Mark reviewed',
      source,
      tool: 'mark_reviewed',
      rowArgs: { id: '/id' },
      feedback: [{ when: { path: '/reviewed', equals: true }, message: 'Build reviewed' }],
    }],
  };
  const blocked = await call(first.client, 'save_workbench', { workbench });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /mark_reviewed.*write/);

  const permissions = (await openPage(connectionUrl)).querySelector('form:has([name=write])');
  assert.equal(permissions.querySelector('[name=write]').value, 'mark_reviewed');
  const allowed = await submit(permissions, { operation: 'permissions', write: 'mark_reviewed' });
  assert.equal(allowed.status, 200);
  const saved = (await call(first.client, 'save_workbench', { workbench })).structuredContent;
  assert.ok(saved.url);
  assert.deepEqual(writes, []);
  const definition = await readFile(join(first.dataDir, 'workbenches', 'review-builds.json'), 'utf8');
  assert.ok(!definition.includes(apiKey.value));
  if (process.platform !== 'win32') {
    const privateDirectory = join(first.dataDir, 'source-connections');
    const directory = await stat(privateDirectory);
    const credentialFile = await stat(join(privateDirectory, source + '.json'));
    assert.equal(directory.mode & 0o777, 0o700);
    assert.equal(credentialFile.mode & 0o777, 0o600);
  }

  assert.equal((await call(first.client, 'request_source_connection', { source })).structuredContent.source, source);
  const failedReplacement = await submit(keyForm, { type: 'api-key', header: apiKey.header, credential: 'wrong-replacement' });
  assert.equal(failedReplacement.status, 502);
  const replacementPage = new JSDOM(await failedReplacement.text()).window.document;
  assert.match(replacementPage.querySelector('[role=alert]').textContent, /HTTP 401.*未更改原连接/);
  assert.equal((await call(first.client, 'request_source_connection', { source })).structuredContent.status, 'ready');
  const port = first.server.address().port;
  await first.client.close();
  await stop(first.server);

  const { client } = await startRunner(t, { dataDir: first.dataDir, port });
  const [ready] = (await call(client, 'list_source_tools')).structuredContent.sources;
  assert.equal(ready.source, source);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.tools.find(tool => tool.name === 'mark_reviewed').writable, true);
  assert.ok(!JSON.stringify(ready).includes(apiKey.value));
  await client.close();
  const page = await (await fetch(saved.url)).text();
  assert.ok(!page.includes(apiKey.value));
  const [action] = actionTargets(page, saved.url);
  const result = await postAction(action, saved.url);
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Build reviewed/);
  assert.deepEqual(writes, [{ id: 42 }]);
});

test('a denied source explains recovery on its connection page and keeps the reconnect URL for the agent', async t => {
  let denied = false;
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({ content: [] }));
  }, { rejectCall: () => denied ? 403 : undefined });
  const { client } = await startRunner(t);
  const { source, connectionUrl } = (await call(client, 'request_source_connection', { url })).structuredContent;
  const form = (await openPage(connectionUrl)).querySelector('form:has([name=credential])');
  assert.equal((await submit(form, { type: 'bearer', credential: 'fixture-token' })).status, 200);
  denied = true;

  const page = await openPage(connectionUrl);
  const feedback = page.querySelector('[role=alert]').textContent;
  assert.match(feedback, /拒绝访问.*HTTP 403.*权限.*重试/);
  assert.doesNotMatch(feedback, /Authorization rejected|https?:\/\//);
  const current = (await call(client, 'request_source_connection', { source })).structuredContent;
  assert.equal(current.status, 'connection_required');
  assert.match(current.error, /Authorization rejected \(HTTP 403\)/);
  assert.ok(current.error.includes(connectionUrl));
});

test('the connection page can grant read access to a verified tool without an annotation', async t => {
  const token = 'fixture-read-token';
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('search_builds', { title: '查询构建' }, () => ({
      content: [{ type: 'text', text: '[{"id":42}]' }],
    }));
    mcp.registerTool('create_build', { annotations: { readOnlyHint: false } }, () => ({ content: [] }));
  }, { token });
  const { client } = await startRunner(t);
  const { source, connectionUrl } = (await call(client, 'request_source_connection', { url: sourceUrl })).structuredContent;
  const form = (await openPage(connectionUrl)).querySelector('form:has([name=credential])');
  assert.equal((await submit(form, { type: 'bearer', credential: token })).status, 200);
  const preview = () => call(client, 'preview_source_tool', { source, tool: 'search_builds' });
  assert.match((await preview()).content[0].text, /not enabled for read/);
  const page = await openPage(connectionUrl);
  const permissions = page.querySelector('form:has([name=read])');
  assert.deepEqual([...permissions.querySelectorAll('[name=read]')].map(input => input.value), ['search_builds']);
  assert.match(permissions.querySelector('[name=read]').labels[0].textContent, /查询构建.*search_builds/);
  assert.match(permissions.textContent, /同一工具只能选择一种权限/);
  assert.equal((await submit(permissions, { operation: 'permissions', read: 'create_build' })).status, 502);
  const conflict = await submit(permissions, { operation: 'permissions', read: 'search_builds', write: 'search_builds' });
  assert.equal(conflict.status, 502);
  const failure = new JSDOM(await conflict.text(), { url: connectionUrl }).window.document;
  assert.match(failure.querySelector('[role=alert]').textContent, /同一工具只能选择一种权限/);
  const retry = [...failure.links].find(link => link.href === connectionUrl);
  assert.ok(retry, 'Users can return to their existing permissions without replacing credentials');
  const recovered = await openPage(retry.href);
  const saved = await submit(recovered.querySelector('form:has([name=read])'), { operation: 'permissions', read: 'search_builds' });
  assert.equal(saved.status, 200);
  const { document } = new JSDOM(await saved.text()).window;
  assert.match(document.querySelector('[role=status]').textContent, /已保存工具权限/);
  assert.equal(document.querySelector('[name=read]').checked, true);
  assert.equal(document.querySelector('[name=write]:checked'), null);
  assert.deepEqual((await preview()).structuredContent.value, [{ id: 42 }]);
  const { tools } = (await call(client, 'request_source_connection', { source })).structuredContent;
  assert.deepEqual(tools.map(({ name, readable, writable }) => ({ name, readable, writable })), [
    { name: 'search_builds', readable: true, writable: false },
    { name: 'create_build', readable: false, writable: false },
  ]);
});

test('a saved workbench links to its manual connection when discovery or a call is denied', async t => {
  const token = 'fixture-revocable-token';
  let rejectedMethod;
  let loseReply = false;
  let writes = 0;
  const sourceUrl = await startSource(t, (mcp, dropReply) => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: '[{"id":42,"branch":"main"}]' }],
    }));
    mcp.registerTool('mark_reviewed', {}, () => {
      writes++;
      if (loseReply) dropReply();
      return { content: [] };
    });
  }, {
    token,
    rejectCall: ({ method, params }) => {
      if (rejectedMethod && method === rejectedMethod) return 401;
      if (rejectedMethod && params?.name === rejectedMethod) return 403;
    },
  });
  const { client } = await startRunner(t);
  const { source, connectionUrl } = (await call(client, 'request_source_connection', { url: sourceUrl })).structuredContent;
  const credential = (await openPage(connectionUrl)).querySelector('form:has([name=credential])');
  assert.equal((await submit(credential, { type: 'bearer', credential: token })).status, 200);
  const permissions = (await openPage(connectionUrl)).querySelector('form:has([name=write])');
  assert.equal((await submit(permissions, { operation: 'permissions', write: 'mark_reviewed' })).status, 200);
  const saved = await call(client, 'save_workbench', { workbench: {
    id: 'reconnect-builds', title: 'Build review', query: { source, tool: 'list_builds' }, rowKey: '/id',
    columns: [{ label: 'Build', path: '/id' }],
    filters: [{ id: 'branch', label: 'Branch', path: '/branch' }],
    actions: [{ id: 'review', label: 'Mark reviewed', source, tool: 'mark_reviewed', rowArgs: {}, resultUrlPath: '/url' }],
  } });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { url } = saved.structuredContent;
  const { document } = await openWorkbenchPage(t, url);
  document.querySelector('#ask-agent').click();
  document.querySelector('#question').value = 'Which build?';
  rejectedMethod = 'list_builds';
  document.querySelector('select').value = 'main';
  document.querySelector('.filters button').click();
  await t.waitFor(() => assert.equal(document.querySelector('[role=alert] a')?.href, connectionUrl));
  assert.equal(document.querySelector('#question').value, 'Which build?');
  assert.equal(document.location.search, '');
  assert.equal(document.querySelector('.filters button').disabled, false);

  rejectedMethod = undefined;
  document.querySelector('.filters button').click();
  await t.waitFor(() => assert.equal(document.location.search, '?branch=main'));
  const action = document.querySelector('tbody form').action;
  for (const method of ['tools/list', 'list_builds', 'mark_reviewed']) {
    rejectedMethod = method;
    const response = method === 'mark_reviewed' ? await postAction(action, url) : await fetch(url);
    assert.equal(response.status, 502);
    const page = new JSDOM(await response.text(), { url }).window.document;
    assert.equal(page.querySelector('a[href$="/connect"]')?.href, connectionUrl);
    assert.match(page.body.textContent, /Authorization rejected/);
    assert.doesNotMatch(page.body.textContent, /操作结果不确定/);
  }
  assert.equal(writes, 0);
  rejectedMethod = undefined;
  loseReply = true;
  const uncertain = await postAction(action, url);
  assert.equal(uncertain.status, 502);
  assert.match(await uncertain.text(), /操作结果不确定/);
  assert.equal(writes, 1);
});

test('a denied interactive read offers reconnection outside the custom view and can be retried', async t => {
  const apiKey = { header: 'x-fixture-key', value: 'original' };
  const url = await startSource(t, mcp => {
    mcp.registerTool('latest_build', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: 'release' }],
    }));
  }, { apiKey });
  const { client } = await startRunner(t);
  const { source, connectionUrl } = (await call(client, 'request_source_connection', { url })).structuredContent;
  async function connect(target) {
    const form = (await openPage(target)).querySelector('form:has([name=credential])');
    const response = await submit(form, { type: 'api-key', header: apiKey.header, credential: apiKey.value });
    assert.equal(response.status, 200);
  }
  await connect(connectionUrl);
  const saved = await call(client, 'save_workbench', { workbench: {
    id: 'latest', title: 'Latest build', reads: [{ id: 'latest', source, tool: 'latest_build' }],
    calls: [{ id: 'current', access: 'read', source, tool: 'latest_build' }],
    custom: { html: '<p>Build</p>', js: 'void 0' },
  } });
  const { document, custom } = await openWorkbenchPage(t, saved.structuredContent.url);
  await t.waitFor(() => assert.ok(custom.defaultView.bench));
  const { bench } = custom.defaultView;
  apiKey.value = 'rotated';
  for (const read of [() => bench.read('latest'), () => bench.call('current')]) {
    await assert.rejects(read(), error => {
      assert.match(error.message, /Authorization rejected/);
      assert.ok(!error.message.includes(connectionUrl));
      return true;
    });
  }
  const link = document.querySelector('#custom a');
  assert.equal(link?.href, connectionUrl);
  await connect(link.href);
  assert.equal(await bench.call('current'), 'release');
  assert.equal(await bench.read('latest'), 'release');
  assert.equal(document.querySelector('#custom a'), null);
});

test('denied writes offer reconnection outside the frame and check permission again after reconnecting', async t => {
  const token = 'private-fixture-token';
  let denied = false;
  let writes = 0;
  const url = await startSource(t, mcp => {
    mcp.registerTool('create_build', { annotations: { readOnlyHint: false } }, () => {
      writes++;
      return { content: [{ type: 'text', text: '{"id":42}' }] };
    });
  }, { token, rejectCall: ({ method }) => denied && method === 'tools/call' ? 401 : undefined });
  const { client } = await startRunner(t);
  const { source, connectionUrl } = (await call(client, 'request_source_connection', { url })).structuredContent;
  async function connect(target) {
    const form = (await openPage(target)).querySelector('form:has([name=credential])');
    assert.equal((await submit(form, { type: 'bearer', credential: token })).status, 200);
  }
  async function allowWrite() {
    const form = (await openPage(connectionUrl)).querySelector('form:has([name=write])');
    assert.equal((await submit(form, { operation: 'permissions', write: 'create_build' })).status, 200);
  }
  await connect(connectionUrl);
  await allowWrite();
  const saved = await call(client, 'save_workbench', { workbench: {
    id: 'new-build', title: 'Build', calls: [{ id: 'create', access: 'write', source, tool: 'create_build' }],
    custom: { html: '<p>Build</p>', js: 'void 0' },
  } });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { document, custom, confirmCall } = await openWorkbenchPage(t, saved.structuredContent.url);
  await t.waitFor(() => assert.ok(custom.defaultView.bench));

  denied = true;
  await assert.rejects(confirmCall('create'), error => {
    assert.equal(error.code, 'failed');
    assert.match(error.message, /Authorization rejected/);
    assert.ok(!error.message.includes(connectionUrl) && !error.message.includes(token));
    return true;
  });
  const link = document.querySelector('#custom a');
  assert.equal(link?.href, connectionUrl);
  denied = false;
  await connect(link.href);
  await assert.rejects(confirmCall('create'), /not enabled for write/);
  assert.equal(writes, 0);
  await allowWrite();
  assert.deepEqual(await confirmCall('create'), { id: 42 });
  assert.equal(writes, 1);
  assert.equal(document.querySelector('#custom a'), null);
});

test('a credential submitted for a confirmed endpoint does not reach a redirect target', async t => {
  let redirected = false;
  const external = createServer((request, response) => {
    if (request.url === '/mcp') {
      response.writeHead(307, { location: '/other-endpoint' }).end();
    } else {
      redirected = true;
      response.writeHead(401).end();
    }
  });
  external.listen(0, '127.0.0.1');
  await once(external, 'listening');
  t.after(() => stop(external));

  const { client } = await startRunner(t);
  const result = await call(client, 'request_source_connection', {
    url: `http://127.0.0.1:${external.address().port}/mcp`,
  });
  const page = await openPage(result.structuredContent.connectionUrl);
  const failed = await submit(page.querySelector('form'), { type: 'api-key', credential: 'fixture-secret-key' });
  assert.equal(failed.status, 502);
  assert.match(await failed.text(), /Check the MCP endpoint URL/);
  assert.equal(redirected, false);
});
