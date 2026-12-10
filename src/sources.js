import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { copilotSourceReference, CopilotRejection, createCopilotSources, normalizeLegacyCopilotSource } from './copilot.js';
import { createCursorSources } from './cursor-sources.js';
import { canAllowWrite, createSourceConnectionStore } from './source-connections.js';
import { createSourceOAuth } from './source-oauth.js';

export const sourceReference = z.union([z.string().min(1), copilotSourceReference])
  .describe('Use the exact source returned by list_source_tools.');

export function sourceLabel(source) {
  return typeof source === 'string' ? source : 'GitHub Copilot';
}

export const normalizeSavedSource = normalizeLegacyCopilotSource;

const sourceConfig = z.record(z.string(), z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  headers: z.record(z.string(), z.string()).optional(),
  read: z.array(z.string()).optional(),
  write: z.array(z.string().min(1)).optional(),
}));

// Servers can also use these codes. Match the SDK's local messages as well.
const noReplyMessages = [
  new McpError(ErrorCode.ConnectionClosed, 'Connection closed').message,
  new McpError(ErrorCode.RequestTimeout, 'Request timed out').message,
];

// Keep the source's error text when its structured details differ from the success schema.
const writeResultSchema = CallToolResultSchema.transform(result =>
  result.isError ? { ...result, structuredContent: undefined } : result);

const argsValidator = schema => new AjvJsonSchemaValidator().getValidator(schema);

export async function createSources(sourcesFile, env, dataDir, connectionUrl, cursorSdk) {
  const copilot = createCopilotSources(dataDir);
  const connections = createSourceConnectionStore(dataDir);
  const cursor = createCursorSources({ sdk: cursorSdk, dataDir, connectionUrl });
  const cursorLogins = new Map();
  const oauth = createSourceOAuth(connections, connectionUrl, (source, options) =>
    withHttpSource(source, options, (_, tools) => tools));
  const copilotSettings = { write: env.WORKBENCH_COPILOT_WRITE?.split(',').map(name => name.trim()) };
  const file = sourcesFile ?? 'sources.local.json';
  let settings;
  try {
    settings = sourceConfig.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    if (sourcesFile || error.code !== 'ENOENT') throw new Error(`Cannot load source configuration "${file}": ${error.message}`);
    settings = {};
  }

  async function withDirectSource(name, run) {
    const source = settings[name];
    const headers = Object.fromEntries(Object.entries(source.headers ?? {}).map(([key, value]) => [
      key,
      value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, variable) => {
        if (!env[variable]) throw new Error(`Source "${name}" needs the ${variable} environment variable for its ${key} header.`);
        return env[variable];
      }),
    ]));
    try {
      return await withHttpSource(source, { requestInit: { headers } }, run);
    } catch (error) {
      const detail = [401, 403].includes(error.code)
        ? `HTTP ${error.code}. Check the configured Authorization header, token validity, and repository or service access.`
        : error.message;
      throw new Error(`Source "${name}": ${detail}`);
    }
  }

  async function withManagedSource(source, run) {
    const { credential } = source;
    if (!credential) throw new Error(`Source "${source.label}" needs a connection. Open ${connectionUrl(source.source)}.`);
    if (credential.type === 'cursor') {
      const { callTool, tools } = await cursor.discover(source);
      return run((params, schema = CallToolResultSchema) => callTool(params, schema), describeTools(tools, source));
    }
    if (credential.type === 'oauth') {
      const reconnectUrl = connectionUrl(source.source);
      return withHttpSource(source, oauth.options(source), run, () => {
        throw Object.assign(new Error(`Source "${source.label}" could not validate OAuth. Reconnect at ${reconnectUrl}.`), {
          reconnectUrl,
        });
      });
    }
    const headers = credential.type === 'bearer'
      ? { Authorization: `Bearer ${credential.value}` }
      : { [credential.header]: credential.value };
    const options = {
      requestInit: { headers },
      fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
    };
    return withHttpSource(source, options, run, error => {
      const detail = [401, 403].includes(error.code)
        ? `Authorization rejected (HTTP ${error.code}).`
        : 'Could not discover tools. Check the MCP endpoint URL and try again.';
      throw new Error(`Source "${source.label}": ${detail} Open ${connectionUrl(source.source)}.`);
    });
  }

  async function withSource(source, run) {
    if (typeof source === 'string') {
      if (Object.hasOwn(settings, source)) return withDirectSource(source, run);
      const managed = await connections.get(source);
      if (managed) return connections.withConnection(source, current => withManagedSource(current, run));
      throw new Error(`Source "${source}" is not configured. Check the runner's source configuration file.`);
    }
    try {
      const tools = describeTools(await copilot.listTools(source), copilotSettings);
      return await run(async (params, schema = CallToolResultSchema) =>
        schema.parse(await copilot.callTool(source, params)), tools);
    } catch (error) {
      throw new Error(`Source "${sourceLabel(source)}": ${error.message}`, { cause: error });
    }
  }

  function withTool({ source, tool }, access, run) {
    return withSource(source, (callTool, tools) => {
      const match = tools.find(candidate => candidate.name === tool);
      if (!match) throw new Error(`Tool "${tool}" was not advertised. Check the tool name and enabled toolsets.`);
      const enabled = access === 'read' ? match.readable : match.writable;
      if (!enabled) throw new Error(`Tool "${tool}" is not enabled for ${access} calls.`);
      return run(callTool, match);
    });
  }

  async function describeConnection(record) {
    const { source, label, cursorConnector, credential } = record;
    const reference = { source, label, connectionUrl: connectionUrl(source), cursorConnector };
    if (credential?.type === 'cursor') reference.account = credential.account;
    if (!credential) {
      const error = record.cursorError && `${record.cursorError} Open ${reference.connectionUrl}.`;
      return { ...reference, status: 'connection_required', error };
    }
    try {
      const tools = await connections.withConnection(record.source, current =>
        withManagedSource(current, (_, tools) => tools));
      return { ...reference, status: 'ready', tools };
    } catch (error) {
      return { ...reference, status: 'connection_required', error: error.message };
    }
  }

  function cancelCursorLogin(source) {
    const login = cursorLogins.get(source);
    cursorLogins.delete(source);
    login?.controller.abort();
  }

  async function startCursorLogin(source) {
    if (!source.cursorConnector) throw new Error('请先选择 Cursor 连接器。');
    const current = cursorLogins.get(source.source);
    if (current?.pending) return current.ready;
    const { promise: ready, resolve } = Promise.withResolvers();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60 * 1000)]);
    const state = { controller, ready, pending: true };
    cursorLogins.set(source.source, state);
    void cursor.login(url => {
      state.url = url;
      resolve();
    }, signal).then(login => connections.withConnection(source.source, async record => {
      signal.throwIfAborted();
      const { account } = await cursor.discover(record, login.apiKey);
      signal.throwIfAborted();
      await cursor.saveLogin(login);
      const write = record.credential?.type === 'cursor' ? record.write : [];
      await connections.save({ ...record, cursorError: undefined, credential: { type: 'cursor', account }, read: [], write });
      oauth.cancel(source.source);
    })).catch(error => {
      state.error = error.detail ?? 'Cursor 账号确认未完成。请重试或直接连接 MCP。';
    }).finally(() => {
      state.url = undefined;
      state.pending = false;
      resolve();
    });
    return ready;
  }

  return {
    connection: connections.get,
    oauth,
    async reserveConnection(inputs) {
      const record = await connections.reserve(inputs);
      if (!record.cursorConnector) return record;
      let account;
      try {
        ({ account } = await cursor.discover(record));
      } catch (error) {
        const pending = { ...record, cursorError: error.detail };
        await connections.save(pending);
        return pending;
      }
      const connected = { ...record, credential: { type: 'cursor', account }, read: [], write: [] };
      await connections.save(connected);
      return connected;
    },
    describeConnection,
    async close() {
      for (const source of cursorLogins.keys()) cancelCursorLogin(source);
      await cursor.close();
    },
    async connectionPageState(source) {
      const current = await describeConnection(source);
      const login = cursorLogins.get(source.source);
      return {
        ...current, cursorLoginUrl: login?.url, cursorLoginError: login?.error,
        authorizationUrl: oauth.authorizationUrl(source.source),
      };
    },
    startCursorLogin,
    cancelCursorLogin,
    setSourceEndpoint(source, url) {
      return connections.withConnection(source.source, current => {
        if (!current.cursorConnector || current.url) throw new Error('此来源的 MCP 地址已确定。');
        return connections.save({ ...current, url: new URL(url).href });
      });
    },
    completeConnection(source, credential) {
      return connections.withConnection(source.source, async current => {
        if (!current.url) throw new Error('请先填写直连的 MCP 地址。');
        const record = { ...current, cursorError: undefined, credential, read: [], write: [] };
        const tools = await withManagedSource(record, (_, tools) => tools);
        await connections.save(record);
        cancelCursorLogin(source.source);
        oauth.cancel(source.source);
        return tools;
      });
    },
    allowWrites(source, write) {
      return connections.withConnection(source.source, async current => {
        const tools = await withManagedSource(current, (_, tools) => tools);
        const available = new Set(tools.filter(canAllowWrite).map(tool => tool.name));
        if (!write.every(name => available.has(name))) throw new Error('只能勾选来源提供的写入工具。');
        const record = { ...current, write };
        await connections.save(record);
        return describeTools(tools, record);
      });
    },
    async list() {
      const references = [...Object.keys(settings).map(source => ({ source })), ...await copilot.list()];
      const configured = await Promise.all(references.map(async ({ source, label, error }) => {
        const reference = label === undefined ? { source } : { source, label };
        if (error) return { ...reference, error };
        try {
          const tools = await withSource(source, (_, tools) => tools);
          return { ...reference, tools };
        } catch (error) {
          return { ...reference, error: error.message };
        }
      }));
      return [...configured, ...await Promise.all((await connections.list()).map(describeConnection))];
    },
    async read({ source, tool, args = {} }) {
      return withTool({ source, tool }, 'read', async callTool =>
        unwrap(await callTool({ name: tool, arguments: args })) ?? null);
    },
    writeArgsValidator(action) {
      return withTool(action, 'write', (_, { inputSchema }) => argsValidator(inputSchema));
    },
    async write({ source, tool, args }) {
      return withTool({ source, tool }, 'write', async (callTool, { inputSchema }) => {
        const validation = argsValidator(inputSchema)(args);
        if (!validation.valid) throw new Error(`Invalid action arguments. ${validation.errorMessage}`);
        let result;
        try {
          result = await callTool({ name: tool, arguments: args }, writeResultSchema);
        } catch (error) {
          if (error instanceof CopilotRejection || (error instanceof McpError && !noReplyMessages.includes(error.message))) {
            throw error;
          }
          return { status: 'no-reply' };
        }
        return { status: 'received', value: unwrap(result) };
      });
    },
  };
}

async function withHttpSource(source, options, run, discoveryError) {
  const transport = new StreamableHTTPClientTransport(new URL(source.url), options);
  const client = new Client({ name: 'mcp2bench', version: '0.1.0' });
  try {
    const tools = await client.connect(transport).then(() => discover(client)).catch(discoveryError);
    return await run((...params) => client.callTool(...params), describeTools(tools, source));
  } finally {
    try {
      await transport.terminateSession();
    } catch {
      // Some external servers close the session themselves.
    }
    await client.close();
  }
}

function describeTools(tools, source = {}) {
  return tools.map(tool => {
    const writable = source.write?.includes(tool.name) === true;
    return {
      ...tool,
      writable,
      readable: !writable && (tool.annotations?.readOnlyHint === true || source.read?.includes(tool.name) === true),
    };
  });
}

async function discover(client) {
  const tools = [];
  let cursor;
  do {
    const page = await client.listTools({ cursor });
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function unwrap(result) {
  const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
  if (result.isError) throw new Error(text || 'The tool reported an error.');
  if (result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text || undefined;
  }
}
