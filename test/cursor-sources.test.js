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
  const otherKey = 'private-fixture-cursor-other-key';
  let accountId = 781;
  let finishLogin;
  const sdk = {
    ambientKey: () => signedIn ? key : undefined,
    identify: async options => {
      assert.ok([key, otherKey].includes(options.apiKey));
      if (options.apiKey === otherKey) return { userId: 352, userEmail: 'staging@example.test' };
      return { userId: accountId, userEmail: 'release@example.test' };
    },
    login({ openBrowser, store, onLoginUrl, signal }) {
      assert.equal(signedIn, false, 'The runner already has a Cursor account.');
      assert.equal(openBrowser, false);
      assert.equal(store, null);
      onLoginUrl('https://cursor.com/loginDeepControl?fixture=login-challenge');
      return new Promise((resolve, reject) => {
        finishLogin = useOtherAccount => resolve({
          apiKey: useOtherAccount ? otherKey : key, apiKeyExpiresAtMs: Date.now() + 60_000,
        });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    async serve(directory, options) {
      assert.equal(options.host, '127.0.0.1');
      assert.equal(options.port, 0);
      assert.ok([key, otherKey].includes(options.apiKey));
      const staging = options.apiKey === otherKey;
      assert.ok(options.authToken);
      const selectedConnector = await readFile(join(directory, 'bot', 'host-connections', 'account.ts'), 'utf8');
      assert.match(selectedConnector, /servers: \["(?:Build dashboard|Staging dashboard|Missing dashboard)"\]/);
      const missing = selectedConnector.includes('Missing dashboard') || selectedConnector.includes('Staging dashboard') !== staging;
      const launch = { closed: false };
      launches.push(launch);
      return {
        async callTool(...parameters) {
          assert.ok(parameters.length <= 2, 'The tool call must not receive a model session.');
          const [name, input] = parameters;
          if (name === 'discover') return { result: { tools: missing ? [] : [
            { name: 'list_builds', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
            { name: 'mark_reviewed', inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
          ] } };
          if (input.name === 'list_builds') {
            return { result: { reply: { content: [{ type: 'text', text: JSON.stringify([{
              id: 42, branch: staging ? 'staging' : 'release', reviewed: writes.length > 0,
            }]) }] } } };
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
    sdk, key, writes, launches, finishLogin: useOtherAccount => finishLogin(useOtherAccount), switchAccount: () => { accountId = 352; },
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
    assert.equal((await stat(join(first.dataDir, 'cursor', 'account-781.json'))).mode & 0o777, 0o600);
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

test('a Cursor source keeps its grant while a suggested fallback URL is corrected and verified', async t => {
  const token = 'private-fixture-fallback-token';
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: '[{"id":19,"branch":"direct"}]' }],
    }));
  }, { token });
  const incorrectUrl = new URL('/incorrect', sourceUrl).href;
  const fixture = cursorFixture();
  const { client } = await startRunner(t, { cursorSdk: fixture.sdk });
  const { source, connectionUrl } = (await call(client, 'request_source_connection', {
    cursorConnector: 'Build dashboard', url: incorrectUrl,
  })).structuredContent;
  const page = await openPage(connectionUrl);
  const permissions = page.querySelector('form:has([name=write])');
  assert.equal((await submit(permissions, { operation: 'permissions', write: 'mark_reviewed' })).status, 200);
  const endpoint = page.querySelector('form:has([name=url])');
  assert.equal(endpoint.querySelector('[name=url]').value, incorrectUrl);
  assert.equal((await submit(endpoint, { operation: 'endpoint', url: sourceUrl })).status, 200);
  const candidate = (await openPage(connectionUrl)).querySelector('form:has([name=credential])');
  assert.equal((await submit(candidate, { type: 'bearer', credential: 'incorrect-token' })).status, 502);
  const current = (await call(client, 'request_source_connection', { source })).structuredContent;
  assert.equal(current.source, source);
  assert.equal(current.account.id, 781);
  assert.equal(current.tools.find(tool => tool.name === 'mark_reviewed').writable, true);
  assert.equal((await submit(candidate, { type: 'bearer', credential: token })).status, 200);
  const direct = (await call(client, 'request_source_connection', { source })).structuredContent;
  assert.equal(direct.source, source);
  assert.deepEqual(direct.connection, { method: 'bearer', endpoint: sourceUrl });
  assert.equal(direct.account, undefined);
  const connected = await openPage(connectionUrl);
  assert.match(connected.body.textContent, /当前连接.*Bearer/);
  assert.equal(connected.querySelector('[name=url]'), null);
  assert.equal((await submit(endpoint, { operation: 'endpoint', url: incorrectUrl })).status, 502);
  const preview = await call(client, 'preview_source_tool', { source, tool: 'list_builds' });
  assert.deepEqual(preview.structuredContent.value, [{ id: 19, branch: 'direct' }]);
});

test('confirming another Cursor account preserves the saved workbench and rejects rebinding its original source', async t => {
  const fixture = cursorFixture({ signedIn: false });
  const first = await startRunner(t, { cursorSdk: fixture.sdk });
  const reserve = async cursorConnector => (await call(first.client, 'request_source_connection', { cursorConnector })).structuredContent;
  const confirm = async (connection, useOtherAccount) => {
    const form = (await openPage(connection.connectionUrl)).querySelector('form:has([value=cursor])');
    assert.equal((await submit(form, { operation: 'cursor' })).status, 200);
    fixture.finishLogin(useOtherAccount);
  };
  const release = await reserve('Build dashboard');
  await confirm(release);
  await t.waitFor(async () => assert.match((await openPage(release.connectionUrl)).body.textContent, /已连接/));
  const saved = await call(first.client, 'save_workbench', { workbench: {
    id: 'cursor-release', title: 'Release builds', query: { source: release.source, tool: 'list_builds' },
    columns: [{ label: 'Branch', path: '/branch' }],
  } });
  const staging = await reserve('Staging dashboard');
  assert.equal(staging.status, 'connection_required');
  await confirm(staging, true);
  await t.waitFor(async () => assert.match((await openPage(staging.connectionUrl)).body.textContent, /已连接/));
  await confirm(release, true);
  await t.waitFor(async () => assert.match((await openPage(release.connectionUrl)).body.textContent, /Cursor account changed/));

  const port = first.server.address().port;
  await first.client.close();
  await stop(first.server);
  const { client } = await startRunner(t, { dataDir: first.dataDir, port, cursorSdk: fixture.sdk });
  assert.match((await openPage(saved.structuredContent.url)).querySelector('tbody').textContent, /release/);
  const value = (await call(client, 'preview_source_tool', { source: staging.source, tool: 'list_builds' })).structuredContent.value;
  assert.equal(value[0].branch, 'staging');
  const available = (await call(client, 'list_source_tools')).structuredContent.sources;
  assert.equal(available.find(({ source }) => source === release.source).account.id, 781);
  assert.equal(available.find(({ source }) => source === staging.source).account.id, 352);
  const newSource = (await call(client, 'request_source_connection', { cursorConnector: 'Staging dashboard' })).structuredContent;
  assert.equal(newSource.status, 'ready');
  assert.equal(newSource.account.id, 352);
});
