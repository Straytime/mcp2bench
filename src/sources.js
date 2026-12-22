import { readFile } from 'node:fs/promises';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { copilotSourceReference, CopilotRejection, createCopilotSources, normalizeLegacyCopilotSource } from './copilot.js';
import { createCursorSources } from './cursor-sources.js';
import { canAllowRead, canAllowWrite, canEditEndpoint, createSourceConnectionStore, SourceConnectionError } from './source-connections.js';
import { inputNames } from './records.js';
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

// Keep error details separate so the SDK only validates successful output against outputSchema.
const toolResultSchema = CallToolResultSchema.transform(result =>
  result.isError ? { isError: true, content: result.content, errorDetails: result.structuredContent } : result);

function sourceError(source, error, detail = error.message) {
  const wrapped = new Error(`Source "${sourceLabel(source)}": ${detail}`, { cause: error });
  wrapped.rawResult = error.rawResult;
  return wrapped;
}

const argsValidator = schema => new AjvJsonSchemaValidator().getValidator(schema);

function acceptsText(schema) {
  const type = schema?.type;
  if (type) return Array.isArray(type) ? type.includes('string') : type === 'string';
  return schema?.anyOf?.some(acceptsText) || schema?.oneOf?.some(acceptsText);
}

class SourceAuthorizationError extends SourceConnectionError {}

const connectionHints = {
  401: '来源未接受凭据（HTTP 401）。请检查凭据后重试。',
  403: '来源拒绝访问（HTTP 403）。请确认账号有访问权限后重试。',
};

function authorizationRejection(error) {
  if (error instanceof StreamableHTTPError && [401, 403].includes(error.code)) {
    return `Authorization rejected (HTTP ${error.code}).`;
  }
  if (error instanceof UnauthorizedError) return 'OAuth authorization is required.';
}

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
      throw sourceError(name, error, detail);
    }
  }

  async function withManagedSource(source, run) {
    const { credential } = source;
    const reconnectUrl = connectionUrl(source.source);
    if (!credential) throw new SourceConnectionError(source, 'This source needs a connection.', reconnectUrl);
    if (credential.type === 'cursor') {
      const { callTool, tools } = await cursor.discover(source);
      return run((params, schema = CallToolResultSchema) => callTool(params, schema), describeTools(tools, source));
    }
    const usingOAuth = credential.type === 'oauth';
    const options = usingOAuth ? oauth.options(source) : {
      requestInit: { headers: credential.type === 'bearer' ? { Authorization: `Bearer ${credential.value}` } :
        { [credential.header]: credential.value } },
      fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
    };
    return withHttpSource(source, options, run,
      error => {
        const detail = authorizationRejection(error) ?? (usingOAuth ? 'Could not validate OAuth.' :
          'Could not discover tools. Check the MCP endpoint URL and try again.');
        const failure = new SourceConnectionError(source, detail, reconnectUrl);
        if (error instanceof StreamableHTTPError) failure.connectionHint = connectionHints[error.code];
        throw failure;
      },
      error => {
        const detail = authorizationRejection(error);
        if (detail) throw new SourceAuthorizationError(source, detail, reconnectUrl);
        throw error;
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
      throw sourceError(source, error);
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

  async function describeConnection(record, forPage = false) {
    const { source, label, cursorConnector, credential, url } = record;
    const reference = { source, label, connectionUrl: connectionUrl(source), cursorConnector };
    if (!credential) {
      const error = record.cursorError && `${record.cursorError} Open ${reference.connectionUrl}.`;
      return { ...reference, status: 'connection_required', error };
    }
    if (credential.type === 'cursor') {
      reference.account = credential.account;
      reference.connection = { method: 'cursor' };
    } else {
      const endpoint = new URL(url);
      reference.connection = { method: credential.type, endpoint: endpoint.origin + endpoint.pathname };
    }
    try {
      const tools = await connections.withConnection(record.source, current =>
        withManagedSource(current, (_, tools) => tools));
      return { ...reference, status: 'ready', tools };
    } catch (error) {
      const message = forPage ? error.connectionHint ?? error.message : error.message;
      return { ...reference, status: 'connection_required', error: message };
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
      await cursor.saveLogin(login, account);
      const keepPermissions = record.credential?.type === 'cursor';
      await connections.save({
        ...record, cursorError: undefined, credential: { type: 'cursor', account },
        read: keepPermissions ? record.read : [], write: keepPermissions ? record.write : [],
      });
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
      const current = await describeConnection(source, true);
      const login = cursorLogins.get(source.source);
      return {
        ...current, cursorLoginUrl: login?.url, cursorLoginError: login?.error,
        authorizationUrl: oauth.authorizationUrl(source.source),
      };
    },
    startCursorLogin,
    cancelCursorLogin,
    setSourceEndpoint(source, url) {
      return connections.withConnection(source.source, async current => {
        if (!canEditEndpoint(current)) throw new Error('此来源的 MCP 地址已确定。');
        const endpoint = new URL(url).href;
        if (endpoint === current.url) return;
        await connections.save({ ...current, url: endpoint });
        oauth.cancel(current.source);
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
    setToolPermissions(source, { read, write }) {
      return connections.withConnection(source.source, async current => {
        const tools = await withManagedSource(current, (_, tools) => tools);
        const unclassified = new Set(tools.filter(canAllowRead).map(tool => tool.name));
        const available = new Set(tools.filter(canAllowWrite).map(tool => tool.name));
        if (!read.every(name => unclassified.has(name))) throw new Error('只能为未标明读写类型的工具授予只读权限。');
        if (!write.every(name => available.has(name))) throw new Error('只能勾选来源提供的写入工具。');
        if (read.some(name => write.includes(name))) throw new Error('同一工具只能选择一种权限。');
        const record = { ...current, read, write };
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
      return [...configured, ...await Promise.all((await connections.list()).map(source => describeConnection(source)))];
    },
    async read({ source, tool, args = {} }, inputs, raw) {
      return withTool({ source, tool }, 'read', async (callTool, { inputSchema }) => {
        if (inputs !== undefined) {
          args = { ...args, ...inputs };
          const validation = argsValidator(inputSchema)(args);
          if (!validation.valid) throw new Error(`Invalid read arguments. ${validation.errorMessage}`);
        }
        return unwrap(await callTool({ name: tool, arguments: args }, toolResultSchema), raw) ?? null;
      });
    },
    previewArgsValidator(access, binding) {
      return withTool(binding, access, (_, { inputSchema }) => {
        const label = binding.access ? `Call "${binding.id}"`
          : access === 'read' ? `Read "${binding.id}"` : `Action "${binding.label}"`;
        const { args = {}, rowArgs = {} } = binding;
        const inputArgs = inputNames(binding);
        const bound = new Set();
        const fields = { args: Object.keys(args), rowArgs: Object.keys(rowArgs), inputArgs };
        for (const [field, names] of Object.entries(fields)) {
          for (const name of names) {
            if (bound.has(name)) throw new Error(`${label} ${field}: "${name}" is already bound.`);
            if (binding.access && inputSchema.additionalProperties === false &&
                !inputSchema.patternProperties && !Object.hasOwn(inputSchema.properties ?? {}, name)) {
              throw new Error(`${label} ${field}: unknown argument "${name}" for "${binding.tool}".`);
            }
            if (!binding.access && field === 'inputArgs' && !acceptsText(inputSchema.properties?.[name])) {
              throw new Error(`${label} inputArgs: "${name}" must name a text argument of "${binding.tool}".`);
            }
            bound.add(name);
          }
        }
        const missing = inputSchema.required?.find(name => !bound.has(name));
        if (missing) throw new Error(`${label} is missing required property '${missing}'.`);
        // Cross-field constraints need the complete call. Check fixed values independently until then.
        if (binding.access && inputArgs.length) {
          const { properties, patternProperties, additionalProperties, definitions, $defs } = inputSchema;
          return argsValidator({ type: 'object', properties, patternProperties, additionalProperties, definitions, $defs });
        }
        return argsValidator({ ...inputSchema, required: [] });
      });
    },
    async write({ source, tool, args }, raw) {
      return withTool({ source, tool }, 'write', async (callTool, { inputSchema }) => {
        const validation = argsValidator(inputSchema)(args);
        if (!validation.valid) throw new Error(`Invalid action arguments. ${validation.errorMessage}`);
        let result;
        try {
          result = await callTool({ name: tool, arguments: args }, toolResultSchema);
        } catch (error) {
          if (authorizationRejection(error) || error instanceof SourceAuthorizationError || error instanceof CopilotRejection ||
              (error instanceof McpError && !noReplyMessages.includes(error.message))) {
            throw error;
          }
          return { status: 'no-reply' };
        }
        return { status: 'received', value: unwrap(result, raw) };
      });
    },
  };
}

async function withHttpSource(source, options, run, discoveryError, callError) {
  const transport = new StreamableHTTPClientTransport(new URL(source.url), options);
  const client = new Client({ name: 'mcp2bench', version: '0.1.0' });
  try {
    const tools = await client.connect(transport).then(() => discover(client)).catch(discoveryError);
    return await run((...params) => client.callTool(...params).catch(callError), describeTools(tools, source));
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
      readable: !writable && (tool.annotations?.readOnlyHint === true ||
        (canAllowRead(tool) && source.read?.includes(tool.name) === true)),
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

function withoutMetadata({ _meta, ...block }) {
  if (block.type === 'resource') block.resource = withoutMetadata(block.resource);
  return block;
}

function unwrap(result, raw = false) {
  const texts = result.content.filter(item => item.type === 'text').map(item => item.text);
  const text = texts.join('\n');
  const rawResult = raw && {
    content: result.content.map(withoutMetadata),
    structuredContent: result.isError ? result.errorDetails : result.structuredContent,
  };
  if (result.isError) {
    const error = new Error(text || 'The tool reported an error.');
    if (raw) error.rawResult = rawResult;
    throw error;
  }
  if (raw) return rawResult;
  if (result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return texts.length ? text : undefined;
  }
}
