import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

const host = 'github-copilot';
export const githubMcpServer = 'github-mcp-server';
const endpointFile = dataDir => join(dataDir, 'copilot-socket');

export const sourceReference = z.union([
  z.string().min(1),
  z.strictObject({
    host: z.literal(host),
    session: z.string().min(1),
    server: z.literal(githubMcpServer),
    account: z.string().min(1),
    accountHost: z.string().min(1),
  }),
]).describe('Use the exact source returned by list_source_tools.');

export function sourceLabel(source) {
  return typeof source === 'string' ? source : `GitHub Copilot / ${source.server} (${source.account})`;
}

function reconnect(source) {
  return `Return to GitHub Copilot session ${source.session} and check its ${source.server} connection for ${source.account}. If you are using a different session or account, preview and save the workbench with the new source.`;
}

export class CopilotRejection extends Error {}

export function createCopilotSources(dataDir) {
  async function call(operation, input = {}) {
    let socketPath;
    try {
      socketPath = await readFile(endpointFile(dataDir), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    return new Promise((resolve, reject) => {
      const connection = request({ socketPath, method: 'POST', path: '/' + operation }, async response => {
        try {
          resolve(JSON.parse(await readBody(response)));
        } catch (error) {
          reject(error);
        }
      });
      connection.on('error', error => {
        if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
          || (error.code === 'ECONNRESET' && operation !== 'call')) resolve();
        else reject(error);
      });
      connection.end(JSON.stringify(input));
    });
  }

  async function requireSource(operation, source, input) {
    let reply;
    try {
      reply = await call(operation, { source, ...input });
    } catch (error) {
      throw new Error(`${error.message} ${reconnect(source)}`, { cause: error });
    }
    if (!reply) throw new CopilotRejection(reconnect(source));
    if (reply.error) {
      const { message, code, data } = reply.error;
      const denied = /\bpermission (?:was )?denied\b/i.test(message);
      const ReplyError = reply.dispatched && !denied ? Error : CopilotRejection;
      throw Object.assign(new ReplyError(`${message} ${reconnect(source)}`), { code, data });
    }
    return reply.value;
  }

  return {
    async list() { return (await call('list'))?.value ?? []; },
    listTools: source => requireSource('tools', source),
    callTool: (source, { name, arguments: args }) => requireSource('call', source, { name, args }),
  };
}

export async function startCopilotBridge({ session, dataDir = '.workbench' }) {
  const mcp = session.rpc.mcp;
  const serverName = githubMcpServer;

  async function currentSource() {
    const { servers } = await mcp.list();
    if (!servers.some(server => server.name === serverName && server.source === 'builtin' && server.status === 'connected')) return;
    const { isAuthenticated, login, host: accountHost } = await session.rpc.gitHubAuth.getStatus();
    if (isAuthenticated && login && accountHost) {
      return { host, session: session.sessionId, server: serverName, account: login, accountHost };
    }
  }

  async function handle(operation, { source, name, args }) {
    const current = await currentSource();
    if (operation === '/list') return { value: current ? [current] : [] };
    if (!current || Object.keys(current).some(key => current[key] !== source?.[key])) {
      throw new Error('The saved GitHub MCP connection is unavailable.');
    }
    if (operation === '/tools') return { value: (await mcp.listTools({ serverName })).tools };
    if (operation === '/call') {
      try {
        return { value: await mcp.callTool({ serverName, toolName: name, arguments: args }) };
      } catch (error) {
        return { error: serializeError(error), dispatched: true };
      }
    }
    throw new Error('Unknown Copilot bridge operation.');
  }

  await mkdir(dataDir, { recursive: true });
  // Only processes running as this user can reach the bridge. The browser uses the runner's existing routes.
  const directory = await mkdtemp(join(tmpdir(), 'mcp2b-'));
  const socketPath = join(directory, 'copilot.sock');
  const server = createServer(async (incoming, response) => {
    let reply;
    try {
      if (incoming.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' }).end();
        return;
      }
      reply = await handle(incoming.url, JSON.parse(await readBody(incoming)));
    } catch (error) {
      reply = { error: serializeError(error) };
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(reply));
  });
  const close = async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const listening = once(server, 'listening');
    server.listen(socketPath);
    await listening;
    await writeFile(endpointFile(dataDir), socketPath);
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}

function serializeError({ message, code, data }) {
  const detail = [message, data?.reason, data?.message].find(value => typeof value === 'string' && value)
    ?? 'Copilot could not call the GitHub MCP connection.';
  return { message: detail, code, data };
}

async function readBody(stream) {
  stream.setEncoding('utf8');
  let body = '';
  for await (const chunk of stream) body += chunk;
  return body;
}
