import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createRunner } from '../src/server.js';

async function listen(t, server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => stop(server));
  return `http://127.0.0.1:${server.address().port}`;
}

export async function stop(server) {
  if (server.listening) {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

export async function fixtureDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mcp2bench-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export async function writeSavedFixture(dataDir, workbench) {
  const directory = join(dataDir, 'workbenches');
  await mkdir(directory, { recursive: true });
  const filename = join(directory, workbench.id + '.json');
  await writeFile(filename, JSON.stringify(workbench) + '\n');
  return filename;
}

export async function startRunner(t, { dataDir, sources, env = {}, port, cursorSdk } = {}) {
  dataDir ??= await fixtureDirectory(t);
  const sourcesFile = join(dataDir, 'sources.json');
  await writeFile(sourcesFile, JSON.stringify(sources ?? {}));

  const server = await createRunner({ dataDir, sourcesFile, env, cursorSdk });
  const url = await listen(t, server, port);
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', url)));
  t.after(() => client.close());
  return { client, url, server, dataDir };
}

export async function startSource(t, registerTools, { token, apiKey, rejectCall } = {}) {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    if (token && request.headers.authorization !== `Bearer ${token}` ||
        apiKey && request.headers[apiKey.header] !== apiKey.value) {
      const rejected = token ? request.headers.authorization : request.headers[apiKey.header];
      response.writeHead(401).end('Invalid credential ' + rejected);
      return;
    }
    let message;
    if (rejectCall) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      message = JSON.parse(Buffer.concat(chunks).toString());
      const status = rejectCall(message);
      if (status) {
        response.writeHead(status).end('Authorization rejected');
        return;
      }
    }
    const mcp = new McpServer({ name: 'test-source', version: '1.0.0' });
    registerTools(mcp, () => response.destroy());
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    response.on('close', () => void mcp.close());
    await mcp.connect(transport);
    await transport.handleRequest(request, response, message);
  });
  return new URL('/mcp', await listen(t, server)).href;
}

export async function startBuilds(t, records) {
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(records) }],
    }));
  });
  const { client } = await startRunner(t, { sources: { ci: { url } } });
  return { client, records };
}

export async function assertInvalidWorkbench(client, workbench, diagnostic) {
  for (const tool of ['preview_workbench_draft', 'save_workbench']) {
    const result = await call(client, tool, { workbench });
    assert.equal(result.isError, true, result.content[0].text);
    assert.match(result.content[0].text, diagnostic);
  }
}

export function call(client, name, args) {
  return client.callTool({ name, arguments: args });
}

export async function copySelection(t, document, client) {
  let clipboard;
  document.defaultView.navigator.clipboard = { async writeText(text) { clipboard = text; } };
  const copy = document.querySelector('#ask [type=submit]');
  assert.equal(copy.disabled, false);
  copy.click();
  await t.waitFor(() => assert.ok(clipboard, document.querySelector('#ask-status').textContent));
  return { clipboard, read: () => readSelection(client, clipboard) };
}

export function readSelection(client, message) {
  const [, args] = message.match(/read_workbench_selection\((\{.+\})\)/);
  return call(client, 'read_workbench_selection', JSON.parse(args));
}

export function actionTargets(page, pageUrl) {
  const forms = page.matchAll(/<form method="post" action="([^"]+)">/g);
  return Array.from(forms, ([, target]) => new URL(target, pageUrl));
}

export function postAction(target, pageUrl) {
  return fetch(target, { method: 'POST', headers: { Origin: new URL(pageUrl).origin } });
}
