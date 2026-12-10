import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { actionTargets, call, postAction, startRunner, startSource, stop } from './helpers.js';

async function openPage(url) {
  const response = await fetch(url);
  assert.equal(response.status, 200);
  return new JSDOM(await response.text(), { url }).window.document;
}

function submit(form, entries) {
  return fetch(form.action, {
    method: 'POST', headers: { Origin: new URL(form.action).origin }, body: new URLSearchParams(entries),
  });
}

function cursorFixture({ signedIn = true } = {}) {
  const writes = [];
  const launches = [];
  const key = 'private-fixture-cursor-key';
  let accountId = 781;
  let finishLogin;
  const sdk = {
    ambientKey: () => signedIn ? key : undefined,
    identify: async options => {
      assert.equal(options.apiKey, key);
      return { userId: accountId, userEmail: 'release@example.test' };
    },
    login({ openBrowser, store, onLoginUrl, signal }) {
      assert.equal(signedIn, false, 'The runner already has a Cursor account.');
      assert.equal(openBrowser, false);
      assert.equal(store, null);
      onLoginUrl('https://cursor.com/loginDeepControl?fixture=login-challenge');
      return new Promise((resolve, reject) => {
        finishLogin = () => resolve({ apiKey: key, apiKeyExpiresAtMs: Date.now() + 60_000 });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    async serve(directory, options) {
      assert.equal(options.host, '127.0.0.1');
      assert.equal(options.port, 0);
      assert.equal(options.apiKey, key);
      assert.ok(options.authToken);
      const selectedConnector = await readFile(join(directory, 'bot', 'host-connections', 'account.ts'), 'utf8');
      assert.match(selectedConnector, /servers: \["(?:Build dashboard|Missing dashboard)"\]/);
      const launch = { closed: false };
      launches.push(launch);
      return {
        async callTool(...parameters) {
          assert.ok(parameters.length <= 2, 'The tool call must not receive a model session.');
          const [name, input] = parameters;
          if (name === 'discover') return { result: { tools: selectedConnector.includes('Missing dashboard') ? [] : [
            { name: 'list_builds', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
            { name: 'mark_reviewed', inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
          ] } };
          if (input.name === 'list_builds') {
            return { result: { reply: { content: [{ type: 'text', text: JSON.stringify([{ id: 42, branch: 'release', reviewed: writes.length > 0 }]) }] } } };
          }
          assert.equal(input.name, 'mark_reviewed');
          writes.push(input.args);
          return { result: { reply: { content: [], structuredContent: { reviewed: true } } } };
        },
        async close() { launch.closed = true; },
      };
    },
  };
  return {
    sdk, key, writes, launches, finishLogin: () => finishLogin(), switchAccount: () => { accountId = 352; },
  };
}

test('an existing Cursor account provides a selected source to a saved workbench without a model turn', async t => {
  const fixture = cursorFixture();
  const { client, server } = await startRunner(t, { cursorSdk: fixture.sdk });
  const result = await call(client, 'request_source_connection', { cursorConnector: 'Build dashboard' });
  assert.equal(result.isError, undefined, result.content[0].text);
  const { source, connectionUrl, status, cursorConnector, account, tools } = result.structuredContent;
  assert.equal(status, 'ready');
  assert.equal(cursorConnector, 'Build dashboard');
  assert.deepEqual(account, { id: 781, email: 'release@example.test' });
  assert.deepEqual(tools.map(tool => tool.name), ['list_builds', 'mark_reviewed']);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(fixture.key));
  assert.equal((await call(client, 'list_source_tools')).structuredContent.sources[0].source, source);

  const workbench = {
    id: 'cursor-builds', title: 'Build review', query: { source, tool: 'list_builds' }, rowKey: '/id',
    columns: [{ label: 'Branch', path: '/branch' }, { label: 'Reviewed', path: '/reviewed' }],
    actions: [{
      id: 'review', label: 'Mark reviewed', source, tool: 'mark_reviewed', rowArgs: { id: '/id' },
      feedback: [{ when: { path: '/reviewed', equals: true }, message: 'Build reviewed' }],
    }],
  };
  const preview = await call(client, 'preview_source_tool', { source, tool: 'list_builds' });
  assert.deepEqual(preview.structuredContent.value, [{ id: 42, branch: 'release', reviewed: false }]);
  const blocked = await call(client, 'save_workbench', { workbench });
  assert.match(blocked.content[0].text, /mark_reviewed.*write/);
  const page = await openPage(connectionUrl);
  assert.match(page.body.textContent, /Build dashboard/);
  assert.match(page.body.textContent, /release@example.test/);
  const permissions = page.querySelector('form:has([name=write])');
  assert.equal((await submit(permissions, { operation: 'permissions', write: 'mark_reviewed' })).status, 200);
  assert.deepEqual((await call(client, 'preview_workbench_draft', { workbench })).structuredContent.rows, [{ key: '42', cells: ['release', false] }]);
  const saved = (await call(client, 'save_workbench', { workbench })).structuredContent;
  assert.deepEqual(fixture.writes, []);
  await client.close();
  const [action] = actionTargets(await (await fetch(saved.url)).text(), saved.url);
  const response = await postAction(action, saved.url);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Build reviewed/);
  assert.deepEqual(fixture.writes, [{ id: 42 }]);
  assert.match((await openPage(saved.url)).querySelector('tbody').textContent, /true/);
  fixture.switchAccount();
  const mismatched = await fetch(saved.url);
  assert.equal(mismatched.status, 502);
  assert.match(await mismatched.text(), /Cursor account changed/);
  assert.deepEqual(fixture.writes, [{ id: 42 }]);
  await new Promise(resolve => server.close(resolve));
  assert.ok(fixture.launches.every(launch => launch.closed));
});

test('the same workbench source resumes after official Cursor browser sign-in and runner restart', async t => {
  const fixture = cursorFixture({ signedIn: false });
  const first = await startRunner(t, { cursorSdk: fixture.sdk });
  const inputs = { cursorConnector: 'Build dashboard' };
  const reserved = (await call(first.client, 'request_source_connection', inputs)).structuredContent;
  const { source, connectionUrl } = reserved;
  assert.equal(reserved.status, 'connection_required');
  const read = { source, tool: 'list_builds' };
  assert.match((await call(first.client, 'preview_source_tool', read)).content[0].text, /needs a connection/);

  const form = page => page.querySelector('form:has([value=cursor])');
  const signIn = await submit(form(await openPage(connectionUrl)), { operation: 'cursor' });
  assert.equal(signIn.status, 200);
  const local = new JSDOM(await signIn.text(), { url: connectionUrl }).window.document;
  assert.equal(local.querySelector('a[href^="https://cursor.com"]').href, 'https://cursor.com/loginDeepControl?fixture=login-challenge');
  assert.equal(local.querySelector('input[type="password"]'), null);
  const pending = (await call(first.client, 'request_source_connection', { source })).structuredContent;
  assert.equal(pending.status, 'connection_required');
  assert.doesNotMatch(JSON.stringify(pending), /login-challenge/);
  const cancelForm = local.querySelector('form:has([value=cursor-cancel])');
  assert.equal((await submit(cancelForm, { operation: 'cursor-cancel' })).status, 200);
  assert.equal((await call(first.client, 'request_source_connection', { source })).structuredContent.status, 'connection_required');

  assert.equal((await submit(form(await openPage(connectionUrl)), { operation: 'cursor' })).status, 200);
  fixture.finishLogin();
  await t.waitFor(async () => assert.match((await openPage(connectionUrl)).body.textContent, /已连接/));
  const ready = (await call(first.client, 'request_source_connection', { source })).structuredContent;
  assert.equal(ready.source, source);
  assert.equal(ready.account.id, 781);
  assert.doesNotMatch(JSON.stringify(ready), new RegExp(fixture.key));
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(first.dataDir, 'cursor'))).mode & 0o777, 0o700);
    assert.equal((await stat(join(first.dataDir, 'cursor', 'auth.json'))).mode & 0o777, 0o600);
  }
  await first.client.close();
  const port = first.server.address().port;
  await stop(first.server);
  const { client } = await startRunner(t, { dataDir: first.dataDir, port, cursorSdk: fixture.sdk });
  const preview = await call(client, 'preview_source_tool', read);
  assert.deepEqual(preview.structuredContent.value, [{ id: 42, branch: 'release', reviewed: false }]);
});

test('a missing Cursor connector connects directly on the original source reference', async t => {
  const token = 'private-fixture-source-token';
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify([{ id: 19, branch: 'direct' }]) }],
    }));
  }, { token });
  const fixture = cursorFixture();
  const { client } = await startRunner(t, { cursorSdk: fixture.sdk });
  const { source, connectionUrl, error } = (await call(client, 'request_source_connection', {
    cursorConnector: 'Missing dashboard',
  })).structuredContent;
  assert.match(error, /Missing dashboard.*unavailable/);
  const page = await openPage(connectionUrl);
  const endpoint = page.querySelector('form:has([name=url])');
  assert.equal((await submit(endpoint, { operation: 'endpoint', url: sourceUrl })).status, 200);
  const credentialForm = (await openPage(connectionUrl)).querySelector('form:has([name=credential])');
  assert.equal((await submit(credentialForm, { type: 'bearer', credential: 'bad-token' })).status, 502);
  assert.equal((await call(client, 'request_source_connection', { source })).structuredContent.status, 'connection_required');
  assert.equal((await submit(credentialForm, { type: 'bearer', credential: token })).status, 200);
  const ready = (await call(client, 'request_source_connection', { source })).structuredContent;
  assert.equal(ready.source, source);
  assert.equal(ready.status, 'ready');
  const preview = await call(client, 'preview_source_tool', { source, tool: 'list_builds' });
  assert.deepEqual(preview.structuredContent.value, [{ id: 19, branch: 'direct' }]);
});
