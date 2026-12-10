import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { copilotSourceReference, CopilotRejection, createCopilotSources, normalizeLegacyCopilotSource } from './copilot.js';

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

export async function createSources(sourcesFile, env, dataDir) {
  const copilot = createCopilotSources(dataDir);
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
    if (!Object.hasOwn(settings, name)) throw new Error(`Source "${name}" is not configured. Check the runner's source configuration file.`);
    const source = settings[name];
    const headers = Object.fromEntries(Object.entries(source.headers ?? {}).map(([key, value]) => [
      key,
      value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, variable) => {
        if (!env[variable]) throw new Error(`Source "${name}" needs the ${variable} environment variable for its ${key} header.`);
        return env[variable];
      }),
    ]));
    const transport = new StreamableHTTPClientTransport(new URL(source.url), { requestInit: { headers } });
    const client = new Client({ name: 'mcp2bench', version: '0.1.0' });
    try {
      await client.connect(transport);
      const tools = await discover(client);
      return await run((...params) => client.callTool(...params), describeTools(tools, source));
    } catch (error) {
      const detail = [401, 403].includes(error.code)
        ? `HTTP ${error.code}. Check the configured Authorization header, token validity, and repository or service access.`
        : error.message;
      throw new Error(`Source "${name}": ${detail}`);
    } finally {
      try {
        await transport.terminateSession();
      } catch {
        // Some external servers close the session themselves.
      }
      await client.close();
    }
  }

  async function withSource(source, run) {
    if (typeof source === 'string') return withDirectSource(source, run);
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

  return {
    async list() {
      const references = [...Object.keys(settings).map(source => ({ source })), ...await copilot.list()];
      return Promise.all(references.map(async ({ source, label, error }) => {
        const reference = label === undefined ? { source } : { source, label };
        if (error) return { ...reference, error };
        try {
          const tools = await withSource(source, (_, tools) => tools);
          return { ...reference, tools };
        } catch (error) {
          return { ...reference, error: error.message };
        }
      }));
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
