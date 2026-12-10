import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import { actionTargets, call, postAction, startRunner, startSource, stop } from './helpers.js';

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
  assert.match(confirmation, /返回.*搭台/);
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
  assert.match(failure, /401/);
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
