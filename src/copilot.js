import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

export const copilotAdapter = 'github-copilot';
export const githubMcpServer = 'github-mcp-server';
const endpointDirectory = dataDir => join(dataDir, 'copilot-sockets');
const digest = value => createHash('sha256').update(value).digest('hex');
const reconnect = 'Return to the original GitHub Copilot session and check its GitHub MCP connection. To use a different connection or account, preview and save the workbench with the new source.';

const reloadExtension = 'This GitHub Copilot session is using an older workbench extension. Resume the original GitHub Copilot session to load the updated extension.';

export const copilotSourceReference = z.strictObject({
  adapter: z.literal(copilotAdapter),
  id: z.string().min(1),
});

const copilotListing = z.object({ source: copilotSourceReference, label: z.string() });
const legacyCopilotSource = z.strictObject({
  host: z.literal(copilotAdapter),
  session: z.string().min(1),
  server: z.literal(githubMcpServer),
  account: z.string().min(1),
  accountHost: z.string().min(1),
}).transform(({ session, server, account, accountHost }) =>
  referenceFor(digest(session), server, account, accountHost));

function referenceFor(endpoint, server, account, accountHost) {
  const identity = digest(JSON.stringify([server, account, accountHost]));
  return { adapter: copilotAdapter, id: `${endpoint}.${identity}` };
}

export function normalizeLegacyCopilotSource(source) {
  const legacy = legacyCopilotSource.safeParse(source);
  return legacy.success ? legacy.data : source;
}

export class CopilotRejection extends Error {}

export function createCopilotSources(dataDir) {
  const endpoints = endpointDirectory(dataDir);

  async function call(endpoint, operation, input = {}) {
    const socketPath = await readEndpoint(join(endpoints, endpoint));
    if (!socketPath) return;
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
    const endpoint = /^([a-f0-9]{64})\.[a-f0-9]{64}$/.exec(source.id)?.[1];
    if (!endpoint) throw new CopilotRejection(reconnect);
    let reply;
    try {
      reply = await call(endpoint, operation, { source, ...input });
    } catch (error) {
      throw new Error(`${error.message} ${reconnect}`, { cause: error });
    }
    if (!reply) throw new CopilotRejection(reconnect);
    if (reply.error) {
      const { message, code, data } = reply.error;
      const ReplyError = !reply.dispatched || confirmedRejection(reply.error) ? CopilotRejection : Error;
      throw Object.assign(new ReplyError(`${message} ${reconnect}`), { code, data });
    }
    return reply.value;
  }

  return {
    async list() {
      let files;
      try {
        files = await readdir(endpoints);
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
      const listings = (await Promise.all(files.map(async file => (await call(file, 'list'))?.value ?? []))).flat();
      return listings.flatMap(entry => {
        const current = copilotListing.safeParse(entry);
        if (current.success) return [current.data];
        const legacy = legacyCopilotSource.safeParse(entry);
        return legacy.success ? [{ source: legacy.data, label: 'GitHub Copilot', error: reloadExtension }] : [];
      });
    },
    listTools: source => requireSource('tools', source),
    callTool: (source, { name, arguments: args }) => requireSource('call', source, { name, args }),
  };
}

export async function startCopilotBridge({ session, dataDir = '.workbench' }) {
  const mcp = session.rpc.mcp;
  const serverName = githubMcpServer;
  const endpoint = digest(session.sessionId);

  async function currentSource() {
    const { servers } = await mcp.listConfigured();
    const configured = servers.find(server => server.name === serverName);
    // The connected builtin can be absent from this passive inventory. A configured override is visible.
    if (configured && (configured.source !== 'builtin' || !configured.enabled)) return;
    const { isAuthenticated, login, host: accountHost } = await session.rpc.gitHubAuth.getStatus();
    if (isAuthenticated && login && accountHost) {
      return {
        source: referenceFor(endpoint, serverName, login, accountHost),
        label: `GitHub Copilot / ${serverName} (${login} on ${accountHost})`,
      };
    }
  }

  async function handle(operation, { source, name, args }) {
    const current = await currentSource();
    if (operation === '/list') {
      if (!current) return { value: [] };
      await mcp.listTools({ serverName });
      return { value: [current] };
    }
    if (!current || current.source.adapter !== source?.adapter || current.source.id !== source.id) {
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

  const endpoints = endpointDirectory(dataDir);
  await mkdir(endpoints, { recursive: true });
  const endpointFile = join(endpoints, endpoint);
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
    if (await readEndpoint(endpointFile) === socketPath) await rm(endpointFile, { force: true });
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const listening = once(server, 'listening');
    server.listen(socketPath);
    await listening;
    await writeFile(endpointFile, socketPath);
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function readEndpoint(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function confirmedRejection({ message, code, data }) {
  if ([-32700, -32600, -32601, -32602].includes(code) || data?.category === 'permission') return true;

  // Copilot wraps upstream MCP errors, permission decisions and transport failures in InternalError.
  const prefix = 'Request session.mcp.callTool failed with message: ';
  if (code !== -32603 || !message.startsWith(prefix)) return false;
  const detail = message.slice(prefix.length);
  if (/^(McpError: MCP error -?\d+:|MCP tool not found on )/.test(detail)) return true;
  try {
    return ['denied', 'rejected'].includes(JSON.parse(detail)?.resultType);
  } catch {
    return false;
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
