import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import { actionTargets, call, postAction, startRunner, stop } from './helpers.js';

async function startOAuthMcp(t) {
  const clients = new Map();
  const codes = new Map();
  const access = new Map();
  const refresh = new Map();
  const writes = [];
  let exchanges = 0;
  let refreshes = 0;
  let baseUrl;

  const json = (response, data, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  };
  async function readBody(request) {
    const chunks = await Array.fromAsync(request);
    return Buffer.concat(chunks).toString();
  }
  const issue = (response, account, client, reject) => {
    const access_token = 'fixture-private-access-' + randomUUID();
    const refresh_token = 'fixture-private-refresh-' + randomUUID();
    if (!reject) access.set(access_token, account);
    refresh.set(refresh_token, { account, client });
    json(response, { access_token, refresh_token, token_type: 'Bearer', expires_in: 3600 });
  };

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, baseUrl);
    try {
      switch (pathname) {
        case '/.well-known/oauth-protected-resource/mcp':
          json(response, { resource: baseUrl + '/mcp', authorization_servers: [baseUrl], scopes_supported: ['default'] });
          return;
        case '/.well-known/oauth-authorization-server':
          json(response, {
            issuer: baseUrl,
            authorization_endpoint: baseUrl + '/authorize',
            token_endpoint: baseUrl + '/token',
            registration_endpoint: baseUrl + '/register',
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            token_endpoint_auth_methods_supported: ['none'],
            code_challenge_methods_supported: ['S256'],
            authorization_response_iss_parameter_supported: true,
          });
          return;
        case '/register': {
          const registration = JSON.parse(await readBody(request));
          assert.equal(registration.token_endpoint_auth_method, 'none');
          assert.equal(new URL(registration.redirect_uris[0]).hostname, '127.0.0.1');
          const client_id = randomUUID();
          clients.set(client_id, registration.redirect_uris[0]);
          json(response, { ...registration, client_id }, 201);
          return;
        }
        case '/authorize': {
          assert.equal(searchParams.get('redirect_uri'), clients.get(searchParams.get('client_id')));
          assert.equal(searchParams.get('code_challenge_method'), 'S256');
          assert.equal(searchParams.get('resource'), baseUrl + '/mcp');
          assert.equal(searchParams.get('scope'), 'builds');
          assert.ok(searchParams.get('state'));
          if (request.method === 'GET') {
            response.writeHead(200, { 'content-type': 'text/html' }).end(
              '<h1>Build service consent</h1><form method="post"><button name="account" value="release">Authorize the release account</button><button name="account" value="staging">Authorize the staging account</button><button name="account" value="deny">Cancel</button></form>',
            );
            return;
          }
          const account = new URLSearchParams(await readBody(request)).get('account');
          const callback = new URL(searchParams.get('redirect_uri'));
          callback.searchParams.set('state', searchParams.get('state'));
          callback.searchParams.set('iss', baseUrl);
          if (account === 'deny') {
            callback.searchParams.set('error', 'access_denied');
          } else {
            const code = 'fixture-private-code-' + randomUUID();
            codes.set(code, {
              account,
              challenge: searchParams.get('code_challenge'),
              client: searchParams.get('client_id'),
            });
            callback.searchParams.set('code', code);
          }
          response.writeHead(303, { location: callback.href }).end();
          return;
        }
        case '/token': {
          const fields = new URLSearchParams(await readBody(request));
          const client = fields.get('client_id');
          assert.equal(fields.get('resource'), baseUrl + '/mcp');
          if (fields.get('grant_type') === 'refresh_token') {
            refreshes++;
            const token = fields.get('refresh_token');
            const grant = refresh.get(token);
            if (grant?.client !== client) {
              json(response, { error: 'invalid_grant' }, 400);
              return;
            }
            refresh.delete(token);
            issue(response, grant.account, client);
            return;
          }
          assert.equal(fields.get('grant_type'), 'authorization_code');
          const code = fields.get('code');
          const grant = codes.get(code);
          assert.equal(grant?.client, client);
          assert.equal(fields.get('redirect_uri'), clients.get(client));
          assert.equal(createHash('sha256').update(fields.get('code_verifier')).digest('base64url'), grant.challenge);
          codes.delete(code);
          exchanges++;
          issue(response, grant.account, client, grant.account === 'rejected');
          return;
        }
        case '/mcp': {
          if (request.method !== 'POST') {
            response.writeHead(405).end();
            return;
          }
          const account = access.get(request.headers.authorization?.slice('Bearer '.length));
          if (!account) {
            response.writeHead(401, {
              'www-authenticate': `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp", scope="builds"`,
            }).end();
            return;
          }
          const mcp = new McpServer({ name: 'test-oauth-source', version: '1.0.0' });
          mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
            content: [{ type: 'text', text: JSON.stringify([{ id: 42, branch: account }]) }],
          }));
          mcp.registerTool('mark_reviewed', { inputSchema: { id: z.number() } }, args => {
            writes.push({ account, ...args });
            return { content: [{ type: 'text', text: JSON.stringify({ reviewed: true }) }] };
          });
          const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
          response.on('close', () => void mcp.close());
          await mcp.connect(transport);
          await transport.handleRequest(request, response);
          return;
        }
        default:
          response.writeHead(404).end();
      }
    } catch (error) {
      t.diagnostic(error.stack);
      response.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => stop(server));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    url: baseUrl + '/mcp',
    writes,
    get exchanges() { return exchanges; },
    get refreshes() { return refreshes; },
    expireAccess: () => access.clear(),
    revokeRefresh: () => refresh.clear(),
  };
}

async function documentAt(response) {
  assert.equal(response.status, 200);
  return new JSDOM(await response.text(), { url: response.url }).window.document;
}

async function submit(form, values, redirect = 'follow') {
  const url = new URL(form.action);
  return fetch(url, {
    method: 'POST',
    headers: { Origin: url.origin },
    body: new URLSearchParams(values),
    redirect,
  });
}

async function openConsent(connectionUrl) {
  const connection = await documentAt(await fetch(connectionUrl));
  const startForm = connection.querySelector('form:has([name=operation][value=oauth])');
  assert.ok(startForm, 'The connection page offers official OAuth');
  const progress = await documentAt(await submit(startForm, { operation: 'oauth' }));
  assert.match(progress.querySelector('[role=status]').textContent, /等待.*授权/);
  const link = progress.querySelector('a[rel=noreferrer]');
  assert.equal(progress.querySelector('a[rel=noreferrer], input[type=password]'), link,
    'Continue account authorization before offering another credential');
  return { progress, consent: await documentAt(await fetch(link.href)) };
}

async function providerCallback(consent, account) {
  assert.match(consent.body.textContent, /Build service consent/);
  const result = await submit(consent.querySelector('form'), { account }, 'manual');
  assert.equal(result.status, 303);
  return new URL(result.headers.get('location'));
}

function draftFor(source) {
  return {
    id: 'oauth-builds',
    title: 'OAuth builds',
    query: { source, tool: 'list_builds' },
    rowKey: '/id',
    columns: [{ label: 'Branch', path: '/branch' }],
  };
}

test('authorization lets a pending workbench draft continue with the same source', async t => {
  const provider = await startOAuthMcp(t);
  const { client } = await startRunner(t);
  const requested = await call(client, 'request_source_connection', { url: provider.url, label: 'Build service' });
  const { source, status, connectionUrl } = requested.structuredContent;
  assert.equal(status, 'connection_required');
  const workbench = draftFor(source);
  assert.match((await call(client, 'preview_workbench_draft', { workbench })).content[0].text, new RegExp(source));

  const { consent } = await openConsent(connectionUrl);
  const callback = await providerCallback(consent, 'release');
  const connected = await documentAt(await fetch(callback));
  assert.match(connected.body.textContent, /已连接.*返回.*搭台/);
  assert.doesNotMatch(connected.URL.split('?')[0], /callback/);
  assert.doesNotMatch(connected.body.textContent, /fixture-private-/);
  assert.deepEqual(provider.writes, []);
  const resumed = await call(client, 'request_source_connection', { source });
  assert.equal(resumed.structuredContent.source, source);
  assert.equal(resumed.structuredContent.status, 'ready');
  assert.doesNotMatch(JSON.stringify(resumed), /fixture-private-/);
  assert.deepEqual((await call(client, 'preview_workbench_draft', { workbench })).structuredContent.rows, [
    { key: '42', cells: ['release'] },
  ]);
});

test('a saved OAuth workbench survives restart and rotation, and revocation offers reconnection without replay', async t => {
  const provider = await startOAuthMcp(t);
  const first = await startRunner(t);
  const { source, connectionUrl } = (await call(first.client, 'request_source_connection', { url: provider.url })).structuredContent;
  const { consent } = await openConsent(connectionUrl);
  const connected = await documentAt(await fetch(await providerCallback(consent, 'release')));
  const workbench = {
    ...draftFor(source),
    actions: [{
      id: 'review',
      label: 'Mark reviewed',
      source,
      tool: 'mark_reviewed',
      rowArgs: { id: '/id' },
      feedback: [{ when: { path: '/reviewed', equals: true }, message: 'Build reviewed' }],
    }],
  };
  const inputs = { workbench };
  const denied = await call(first.client, 'save_workbench', inputs);
  assert.match(denied.content[0].text, /mark_reviewed.*write/);
  const permission = connected.querySelector('form:has([name=write])');
  await documentAt(await submit(permission, { operation: 'permissions', write: 'mark_reviewed' }));
  const saved = (await call(first.client, 'save_workbench', inputs)).structuredContent;
  assert.deepEqual(provider.writes, []);
  const port = first.server.address().port;
  await first.client.close();
  await stop(first.server);

  const second = await startRunner(t, { dataDir: first.dataDir, port });
  provider.expireAccess();
  const published = await Promise.all([fetch(saved.url), fetch(saved.url)]);
  for (const page of published) {
    assert.equal(page.status, 200);
    assert.match(await page.text(), /release/);
  }
  assert.equal(provider.refreshes, 1, 'parallel reads use the refreshed credential once');
  provider.expireAccess();
  const refreshed = await documentAt(await fetch(saved.url));
  assert.match(refreshed.body.textContent, /release/);
  assert.equal(provider.refreshes, 2, 'the newest refresh token was saved');
  const [action] = actionTargets(refreshed.documentElement.outerHTML, saved.url);
  const result = await postAction(action, saved.url);
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Build reviewed/);
  assert.deepEqual(provider.writes, [{ account: 'release', id: 42 }]);

  provider.expireAccess();
  provider.revokeRefresh();
  const aborted = await postAction(action, saved.url);
  assert.equal(aborted.status, 502);
  const failed = new JSDOM(await aborted.text(), { url: saved.url }).window.document;
  assert.equal(failed.querySelector('a[href$="/connect"]')?.href, connectionUrl);
  const unavailable = await call(second.client, 'request_source_connection', { source });
  assert.equal(unavailable.structuredContent.status, 'connection_required');
  assert.equal(unavailable.structuredContent.connectionUrl, connectionUrl);
  assert.doesNotMatch(JSON.stringify(unavailable), /fixture-private-/);

  const replacement = await openConsent(connectionUrl);
  await documentAt(await fetch(await providerCallback(replacement.consent, 'staging')));
  assert.match((await documentAt(await fetch(saved.url))).body.textContent, /staging/);
  assert.deepEqual(provider.writes, [{ account: 'release', id: 42 }], 'the callback does not replay a saved action');
  const rebound = (await call(second.client, 'request_source_connection', { source })).structuredContent;
  assert.equal(rebound.tools.find(tool => tool.name === 'mark_reviewed').writable, false);
});

test('cancelled, invalid and failed OAuth callbacks preserve the working authorization and permissions', async t => {
  const provider = await startOAuthMcp(t);
  const { client } = await startRunner(t);
  const { source, connectionUrl } = (await call(client, 'request_source_connection', { url: provider.url })).structuredContent;
  const otherConnection = (await call(client, 'request_source_connection', { url: provider.url })).structuredContent;
  const original = await openConsent(connectionUrl);
  const originalCallback = await providerCallback(original.consent, 'release');
  const connected = await documentAt(await fetch(originalCallback));
  await documentAt(await submit(connected.querySelector('form:has([name=write])'), {
    operation: 'permissions',
    write: 'mark_reviewed',
  }));
  assert.equal(provider.exchanges, 1);

  const replay = await documentAt(await fetch(originalCallback));
  assert.match(replay.querySelector('[role=alert]')?.textContent ?? '', /授权已失效.*原连接仍可用/);

  const providerCancelled = await openConsent(connectionUrl);
  const denial = await providerCallback(providerCancelled.consent, 'deny');
  const cancelled = await documentAt(await fetch(denial));
  assert.match(cancelled.querySelector('[role=status]').textContent, /授权已取消.*原连接仍可用/);
  assert.equal(cancelled.querySelector('[role=alert]'), null);

  const locallyCancelled = await openConsent(connectionUrl);
  const cancelForm = locallyCancelled.progress.querySelector('form:has([name=operation][value=cancel-oauth])');
  assert.match((await documentAt(await submit(cancelForm, { operation: 'cancel-oauth' }))).body.textContent, /授权已取消/);
  const cancelledCallback = await providerCallback(locallyCancelled.consent, 'staging');
  assert.match((await documentAt(await fetch(cancelledCallback))).body.textContent, /授权已失效/);

  const replacement = await openConsent(connectionUrl);
  const callback = await providerCallback(replacement.consent, 'rejected');
  const wrongState = new URL(callback);
  wrongState.searchParams.set('state', 'incorrect-state');
  assert.match((await documentAt(await fetch(wrongState))).body.textContent, /授权已失效/);
  const wrongSource = new URL(callback);
  wrongSource.pathname = callback.pathname.replace(source, otherConnection.source);
  const unconnected = await documentAt(await fetch(wrongSource));
  assert.match(unconnected.querySelector('[role=alert]').textContent, /授权已失效/);
  assert.doesNotMatch(unconnected.body.textContent, /原连接仍可用/);
  const wrongIssuer = new URL(callback);
  wrongIssuer.searchParams.set('iss', 'https://incorrect.example');
  assert.match((await documentAt(await fetch(wrongIssuer))).body.textContent, /授权已失效/);
  assert.equal(provider.exchanges, 1);

  const failed = await documentAt(await fetch(callback));
  assert.match(failed.querySelector('[role=alert]').textContent, /OAuth 授权失败.*原连接仍可用/);
  for (const page of [replay, cancelled, failed]) {
    assert.doesNotMatch(page.body.textContent, /已连接。|告诉 Agent 已完成连接/);
  }
  assert.match(failed.body.textContent, /重新进行 OAuth 授权/);
  assert.equal(provider.exchanges, 2, 'the unverified replacement got one token exchange');
  assert.equal(provider.refreshes, 0);
  const [row] = (await call(client, 'preview_workbench_draft', { workbench: draftFor(source) })).structuredContent.rows;
  assert.deepEqual(row, { key: '42', cells: ['release'] });
  const reopened = (await call(client, 'request_source_connection', { source })).structuredContent;
  assert.equal(reopened.tools.find(tool => tool.name === 'mark_reviewed').writable, true);
  assert.deepEqual(provider.writes, []);
});
