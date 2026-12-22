import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { createCodex } from './codex.js';
import { guide } from './design.js';
import { actionPage, homePage, messagePage, sourceConnectionPage, workbenchPage } from './pages.js';
import { sourceConnectionPath, sourceConnectionRequest, sourceEndpoint } from './source-connections.js';
import { createSources, sourceReference } from './sources.js';
import { createWorkbenchStore, identifier, previewWorkbench, publicRows, readTable, runCall, runRowAction, workbenchSchema } from './workbenches.js';

export async function createRunner({ dataDir = '.workbench', sourcesFile, env = process.env, cursorSdk } = {}) {
  const sources = await createSources(sourcesFile, env, dataDir, source =>
    runnerUrl(server.address().port) + sourceConnectionPath(source), cursorSdk);
  const store = createWorkbenchStore(dataDir);
  const codex = createCodex(env);
  const selections = new Map();

  const server = createServer(async (request, response) => {
    const port = request.socket.localPort;
    const host = request.headers.host;
    const origin = request.headers.origin;
    const loopbackHosts = ['127.0.0.1', 'localhost'].map(name => port === 80 ? name : name + ':' + port);
    if (!loopbackHosts.includes(host) || (origin && !loopbackHosts.some(name => origin === 'http://' + name))) {
      response.writeHead(403).end('This runner accepts local requests only.');
      return;
    }

    const baseUrl = runnerUrl(port);
    const { pathname, searchParams } = new URL(request.url, baseUrl);
    if (pathname === '/mcp') {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' }).end();
        return;
      }

      const mcp = createWorkbenchMcp({ sources, store, baseUrl, codex, selections });
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      response.on('close', () => void mcp.close());
      await mcp.connect(transport);
      await transport.handleRequest(request, response);
      return;
    }

    try {
      const oauthCallback = pathname.match(/^\/sources\/([^/]+)\/oauth\/callback$/);
      if (oauthCallback) {
        if (request.method !== 'GET') {
          response.writeHead(405, { allow: 'GET' }).end();
          return;
        }
        const source = await sources.connection(oauthCallback[1]);
        if (!source) {
          sendPage(response, 404, messagePage('找不到来源', '请在原来的搭台对话中重新请求连接。'));
          return;
        }
        const result = await sources.oauth.finish(source.source, searchParams);
        redirectToConnection(response, source.source, result);
        return;
      }

      const connectionMatch = pathname.match(/^\/sources\/([^/]+)\/connect$/);
      if (connectionMatch) {
        await handleSourceConnection(request, response, sources, connectionMatch[1], searchParams);
        return;
      }

      if (request.method === 'GET' && pathname === '/') {
        sendPage(response, 200, homePage(await store.list()));
        return;
      }

      const post = pathname.match(/^\/workbenches\/([^/]+)\/(send|read|call)$/);
      if (request.method === 'POST' && (pathname === '/selections' || (post && identifier.safeParse(post[1]).success))) {
        if (origin !== 'http://' + host) {
          response.writeHead(403).end();
          return;
        }
        const body = JSON.parse(await text(request));
        if (post?.[2] === 'read' || post?.[2] === 'call') {
          try {
            const workbench = await store.get(post[1]);
            const value = await runCall(workbench, post[2], body, sources);
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
          } catch (error) {
            response.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({
              code: error.code === 'no-reply' ? error.code : 'failed',
              message: error.detail ?? error.message, reconnectUrl: error.reconnectUrl, result: error.rawResult,
            }));
          }
        } else if (post) {
          const status = await codex.send(post[1], body)
            .catch(error => error.code === 'ENOENT' || error.code === 'EACCES' ? 503 : 502);
          response.writeHead(status).end();
        } else {
          const reference = randomUUID();
          selections.set(reference, body);
          setTimeout(() => selections.delete(reference), 10 * 60_000).unref();
          response.writeHead(200, { 'content-type': 'text/plain' }).end(reference);
        }
        return;
      }

      const actionMatch = pathname.match(/^\/workbenches\/([^/]+)\/actions\/([^/]+)$/);
      if (actionMatch && actionMatch.slice(1).every(id => identifier.safeParse(id).success)) {
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' }).end();
          return;
        }
        if (origin !== 'http://' + host) {
          response.writeHead(403).end('Open the saved workbench to run this action.');
          return;
        }

        const [, id, actionId] = actionMatch;
        const workbench = await store.get(id);
        const action = workbench?.actions?.find(({ id }) => id === actionId);
        if (action) {
          const fields = new URLSearchParams(await text(request));
          const result = await runRowAction(workbench, action, searchParams.get('row'), sources, fields.get('request'))
            .catch(error => ({ status: 'failed', message: error.message, reconnectUrl: error.reconnectUrl }));
          const status = {
            success: 200, feedback: 200, unconfirmed: 200,
            'missing-row': 409, changed: 409, failed: 502, 'no-reply': 502, unknown: 502,
          }[result.status];
          sendPage(response, status, actionPage(workbench, action, result));
          return;
        }
      }

      const match = pathname.match(/^\/workbenches\/([^/]+)$/);
      if (request.method === 'GET' && match && identifier.safeParse(match[1]).success) {
        const workbench = await store.get(match[1]);
        if (workbench) {
          const { rows } = await readTable(workbench, sources);
          const target = codex.lookup(workbench.id, searchParams.get('_codex'));
          sendPage(response, 200, await workbenchPage({ ...workbench, rows }, searchParams, target?.slice(-6)));
          return;
        }
      }

      sendPage(response, 404, messagePage('找不到工作台', '可以从首页打开已保存的工作台。'));
    } catch (error) {
      sendPage(response, 502, messagePage('工作台暂时无法加载', error.message, error.reconnectUrl));
    }
  });
  server.on('close', () => void sources.close());
  return server;
}

function runnerUrl(port) {
  return 'http://127.0.0.1' + (port === 80 ? '' : ':' + port);
}

const oauthNotices = Object.freeze({
  cancelled: 'OAuth 授权已取消。可以重新授权，或返回原来的搭台对话。',
  failed: 'OAuth 授权失败。请检查服务方的账号和授权范围，再试一次。',
  invalid: '这次 OAuth 授权已失效。请使用当前授权链接，或重新授权。',
});

function redirectToConnection(response, source, result) {
  response.writeHead(303, {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    location: sourceConnectionPath(source) + '?oauth=' + result,
  }).end();
}

async function handleSourceConnection(request, response, sources, reference, searchParams) {
  const source = await sources.connection(reference);
  if (!source) {
    sendPage(response, 404, messagePage('找不到来源', '请在原来的搭台对话中重新请求连接。'));
    return;
  }
  if (request.method === 'GET') {
    const current = await sources.connectionPageState(source);
    const outcome = searchParams.get('oauth');
    const oauthNotice = Object.hasOwn(oauthNotices, outcome) ? oauthNotices[outcome] : undefined;
    sendPage(response, 200, sourceConnectionPage(source, { ...current, oauthNotice }));
    return;
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { allow: 'GET, POST' }).end();
    return;
  }
  if (request.headers.origin !== 'http://' + request.headers.host) {
    response.writeHead(403).end('Open the local connection page to submit credentials.');
    return;
  }
  const fields = await readConnectionForm(request);
  try {
    const operation = fields?.get('operation');
    if (operation === 'cursor' || operation === 'cursor-cancel' || operation === 'endpoint') {
      if (operation === 'cursor') {
        await sources.startCursorLogin(source);
        sources.oauth.cancel(reference);
      }
      if (operation === 'cursor-cancel') sources.cancelCursorLogin(reference);
      if (operation === 'endpoint') {
        const endpoint = sourceEndpoint.safeParse(fields.get('url')?.trim());
        if (!endpoint.success) {
          sendPage(response, 400, sourceConnectionPage(source, { error: '请输入不含凭据或片段的 MCP 地址。' }));
          return;
        }
        await sources.setSourceEndpoint(source, endpoint.data);
      }
      const updated = await sources.connection(reference);
      sendPage(response, 200, sourceConnectionPage(updated, await sources.connectionPageState(updated)));
      return;
    }
    if (operation === 'oauth') {
      const authorizationUrl = await sources.oauth.start(reference);
      sources.cancelCursorLogin(reference);
      sendPage(response, 200, sourceConnectionPage(source, { authorizationUrl }));
      return;
    }
    if (operation === 'cancel-oauth') {
      sources.oauth.cancel(reference);
      redirectToConnection(response, reference, 'cancelled');
      return;
    }
    if (operation === 'permissions') {
      const tools = await sources.setToolPermissions(source, { read: fields.getAll('read'), write: fields.getAll('write') });
      sendPage(response, 200, sourceConnectionPage(source, { tools, permissionsSaved: true }));
      return;
    }
    const credential = fields && manualCredential(fields);
    if (!credential) {
      sendPage(response, 400, sourceConnectionPage(source, { error: '请检查凭据类型、请求头和凭据，再试一次。' }));
      return;
    }
    const tools = await sources.completeConnection(source, credential);
    sendPage(response, 200, sourceConnectionPage({ ...source, credential }, { tools }));
  } catch (error) {
    let message = error.connectionHint ?? error.message;
    if (source.credential) message += ' 此次尝试未更改原连接。';
    else if (!error.connectionHint) message += ' 请检查凭据或 MCP 地址后重试。';
    sendPage(response, 502, sourceConnectionPage(source, { error: message }));
  }
}

async function readConnectionForm(request) {
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (body.length > 16_384) return null;
  }
  return new URLSearchParams(body);
}

function manualCredential(fields) {
  const type = fields.get('type');
  const value = fields.get('credential')?.trim();
  const header = fields.get('header')?.trim() || 'X-API-Key';
  if (!value || !['bearer', 'api-key'].includes(type)) return null;
  try {
    new Headers([[type === 'bearer' ? 'Authorization' : header, value]]);
  } catch {
    return null;
  }
  return type === 'bearer' ? { type, value } : { type, header, value };
}

function createWorkbenchMcp({ sources, store, baseUrl, codex, selections }) {
  const mcp = new McpServer({ name: 'mcp2bench', version: '0.1.0' }, {
    instructions: 'To build a workbench, list external tools and preview relevant reads. Use columns for simple tables. For layouts, interactive reads or forms, get a preset from get_workbench_design. Request section design before adding a custom component to a preset or writing a custom view. To edit, begin with get_workbench. Preview the draft, then save and share its web address. On save or open, share collaborationUrl for this conversation when available. If a source needs a connection or tool permissions, share its local connection URL. Ask the user to return to the same task after connecting and reuse the same source reference. Ask the user to enable only verified read-only tools for queries when annotations are missing. Declare calls for preset controls or custom bench.call on user interaction. A standalone form needs no rows. Each write requires separate confirmation in the saved view.',
  });
  const summary = ({ id, title }) => ({ id, title, url: `${baseUrl}/workbenches/${id}` });
  const webLink = ({ title, url, collaborationUrl }) => collaborationUrl
    ? `${title} · [Open for this Codex conversation](${collaborationUrl}) · [Bookmark](${url})`
    : `${title} · [Open in browser](${url})`;
  async function load(id) {
    const workbench = await store.get(id);
    if (!workbench) throw new Error(`No saved workbench with id "${id}".`);
    return workbench;
  }

  registerTool(mcp, 'list_source_tools', 'List configured external MCP sources and their advertised tools or connection errors.', {}, async () => ({
    sources: await sources.list(),
  }));
  registerTool(mcp, 'request_source_connection', 'Select a Cursor account MCP by its exact Dashboard connector name. Use the name shown in the host when it matches the Dashboard entry, or ask the user for that name. Reserve a remote Streamable HTTP URL for a direct connection or as a fallback on the same Cursor source. Reopen an existing source by its reference. Share the local connection page for sign-in, credentials, or tool permissions.', sourceConnectionRequest, async inputs => {
    const source = inputs.source ? await sources.connection(inputs.source) : await sources.reserveConnection(inputs);
    if (!source) throw new Error(`Source "${inputs.source}" was not reserved by the runner.`);
    return sources.describeConnection(source);
  }, { readOnlyHint: false });
  registerTool(mcp, 'preview_source_tool', 'Call an advertised read-only external tool and inspect the result for field mapping.', {
    source: sourceReference,
    tool: z.string(),
    args: z.record(z.string(), z.unknown()).optional(),
  }, async inputs => ({ value: await sources.read(inputs) }));
  registerTool(mcp, 'get_workbench_design', 'Request section searchPreset (OpenAI Docs with excerpts), buildPreset (failed builds to GitHub Issue), trendPreset (adds a clickable trend chart), issuePreset (blank Issue form and optional comment) or markdownPreset (adds a local Markdown preview). Use the named object as workbench. Replace YOUR-OWNER and YOUR-REPO throughout. Request design (DESIGN.md) for components and custom APIs, css for shared styles, or example, actionExample, searchExample or callExample for custom views. Omit section for everything.', {
    section: z.enum(Object.keys(guide)).optional(),
  }, async ({ section }) => section ? { [section]: guide[section] } : guide);
  registerTool(mcp, 'get_workbench', 'Read the complete saved definition to edit and preview it under the same id.', { id: identifier }, async ({ id }) => ({
    workbench: await load(id),
  }));
  registerTool(mcp, 'preview_workbench_draft', 'Validate declarations and run fixed queries without saving, running custom code or invoking on-demand calls.', {
    workbench: workbenchSchema,
  }, async ({ workbench }) => previewWorkbench(workbench, sources));
  registerTool(mcp, 'save_workbench', 'Check declarations and run fixed queries, then save under the stable id. On-demand calls run in the saved view. Share collaborationUrl when available, otherwise url.', {
    workbench: workbenchSchema,
  }, async ({ workbench }, extra) => {
    await previewWorkbench(workbench, sources);
    await store.save(workbench);
    return codex.connect(summary(workbench), extra);
  }, { readOnlyHint: false, format: webLink });
  mcp.registerTool('read_workbench_selection', {
    description: 'Read the selected element, quoted text and its source, or original PNG crop using the temporary reference from the user.',
    inputSchema: { reference: z.uuid() },
    annotations: { readOnlyHint: true },
  }, async ({ reference }) => {
    const selection = selections.get(reference);
    if (!selection) {
      return { isError: true, content: [{ type: 'text', text: 'This selection has expired or the runner restarted. Ask the user to share it again.' }] };
    }
    if (selection.png) return { content: [{ type: 'image', mimeType: 'image/png', data: selection.png }] };
    return { structuredContent: selection, content: [{ type: 'text', text: JSON.stringify(selection) }] };
  });
  registerTool(mcp, 'list_workbenches', 'List saved workbenches and their web addresses.', {}, async () => ({
    workbenches: (await store.list()).map(summary),
  }));
  registerTool(mcp, 'open_workbench', 'Read current data from a saved workbench. Link to collaborationUrl when available, otherwise url.', { id: identifier }, async ({ id }, extra) => {
    const workbench = await load(id);
    const table = await readTable(workbench, sources);
    const { columns, filters, actions } = table;
    return {
      ...codex.connect(summary(workbench), extra), columns, filters, actions,
      rows: publicRows(table, { includeSource: true }),
    };
  }, { format: webLink });
  return mcp;
}

function registerTool(mcp, name, description, inputSchema, run, { readOnlyHint = true, format = JSON.stringify } = {}) {
  mcp.registerTool(name, { description, inputSchema, annotations: { readOnlyHint } }, async (inputs, extra) => {
    try {
      const value = await run(inputs, extra);
      return { structuredContent: value, content: [{ type: 'text', text: format(value) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
}

function sendPage(response, status, content) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-security-policy': "frame-ancestors 'none'",
    'content-type': 'text/html; charset=utf-8',
  }).end(content);
}
