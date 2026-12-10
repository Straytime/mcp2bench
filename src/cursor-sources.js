import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const backendUrl = 'https://api2.cursor.sh';
const loginHosts = new Set(['cursor.com', 'www.cursor.com', 'grok.com', 'www.grok.com']);

async function loadSdk() {
  const [{ Cursor, FileCredentialStore }, { serve, resolveApiKeySync }] = await Promise.all([
    import('@cursor/sdk'), import('@grok/agent-sdk'),
  ]);
  return {
    serve, identify: Cursor.me, login: Cursor.auth.login,
    async ambientKey() {
      const key = resolveApiKeySync()?.apiKey;
      if (key) return key;
      const saved = await new FileCredentialStore().load();
      if (saved && (saved.apiKeyExpiresAtMs ?? Infinity) > Date.now()) return saved.apiKey;
    },
  };
}

export function createCursorSources({ sdk, dataDir, connectionUrl }) {
  let provider;
  let store;
  const getSdk = () => sdk ?? (provider ??= loadSdk());
  const getStore = () => store ??= import('@cursor/sdk').then(({ FileCredentialStore }) =>
    new FileCredentialStore(join(dataDir, 'cursor', 'auth.json')));
  const runtimes = new Map();

  function runtime(apiKey, connector, serve) {
    const key = JSON.stringify([connector, apiKey]);
    if (!runtimes.has(key)) {
      const launch = startRuntime(connector, apiKey, serve).catch(error => {
        runtimes.delete(key);
        throw error;
      });
      runtimes.set(key, launch);
    }
    return runtimes.get(key);
  }

  function reconnect(source, detail) {
    const reconnectUrl = connectionUrl(source.source);
    return Object.assign(new Error(`Source "${source.label}": ${detail} Open ${reconnectUrl}.`), { detail, reconnectUrl });
  }

  async function discover(source, explicitKey) {
    let sdk, apiKey, user;
    try {
      sdk = await getSdk();
      const saved = explicitKey ? null : await (await getStore()).load();
      const savedKey = saved && saved.apiKeyExpiresAtMs > Date.now() ? saved.apiKey : undefined;
      apiKey = explicitKey ?? savedKey ?? await sdk.ambientKey();
      if (apiKey) user = await sdk.identify({ apiKey });
    } catch {
      // SDK errors can contain credential or account transport details.
    }
    if (user?.userId == null) throw reconnect(source, 'Connect your Cursor account or use the direct MCP connection.');
    const account = { id: user.userId, email: user.userEmail };
    if (source.credential?.type === 'cursor' && source.credential.account.id !== account.id) {
      throw reconnect(source, 'Cursor account changed. Sign in to the original account or request a new source.');
    }

    let handle, tools;
    try {
      handle = await runtime(apiKey, source.cursorConnector, sdk.serve);
      const result = await handle.callTool('discover', {});
      tools = !result.isError && result.result?.tools;
    } catch {
      // The selected connector is also unavailable when discovery fails.
    }
    if (!tools?.length) throw reconnect(source, `Cursor connector "${source.cursorConnector}" is unavailable. Check its dashboard connection or connect directly.`);
    async function callTool({ name, arguments: args }, schema) {
      const result = await handle.callTool('invoke', { name, args });
      if (result.isError || !result.result?.reply) throw reconnect(source, 'Cursor could not complete the MCP call.');
      return schema.parse(result.result.reply);
    }
    return { account, tools: tools.map(tool => ({ ...tool, inputSchema: tool.inputSchema ?? { type: 'object' } })), callTool };
  }

  return {
    discover,
    async login(onLoginUrl, signal) {
      const sdk = await getSdk();
      return sdk.login({
        backendUrl, apiKeyName: 'MCP2bench', openBrowser: false, store: null, signal,
        onLoginUrl(value) {
          const url = new URL(value);
          if (url.protocol !== 'https:' || !loginHosts.has(url.host) || url.username || url.password) {
            throw new Error('Unexpected Cursor sign-in URL.');
          }
          onLoginUrl(url.href);
        },
      });
    },
    async saveLogin({ apiKey, apiKeyExpiresAtMs, email }) {
      await (await getStore()).save({ version: 1, backendUrl, apiKey, apiKeyExpiresAtMs, email, createdAtMs: Date.now() });
    },
    async close() {
      const active = [...runtimes.values()];
      runtimes.clear();
      await Promise.allSettled(active.map(async launch => (await launch).close()));
    },
  };
}

async function startRuntime(connector, apiKey, serve) {
  const directory = await mkdtemp(join(tmpdir(), 'mcp2bench-cursor-'));
  const sdk = JSON.stringify(fileURLToPath(import.meta.resolve('@grok/agent-sdk')));
  try {
    await writeFile(join(directory, 'package.json'), '{"type":"module","private":true}\n');
    const bot = join(directory, 'bot');
    await Promise.all(['host-connections', 'tools'].map(name => mkdir(join(bot, name), { recursive: true })));
    const files = {
      'agent.ts': `import { defineAgent } from ${sdk};\nexport default defineAgent({ name: 'MCP2bench Cursor connection' });\n`,
      'instructions.md': 'MCP2bench calls this connection directly.\n',
      'host-connections/account.ts': `import { defineConnection } from ${sdk};\nexport default defineConnection({ cursorAccount: true, servers: [${JSON.stringify(connector)}] });\n`,
      'tools/discover.ts': `import { defineTool } from ${sdk};
export default defineTool({
  description: 'Discover the selected connector tools.',
  effect: 'read',
  async execute(_, ctx) { return { tools: await ctx.host.mcp.listTools('account') }; },
});\n`,
      'tools/invoke.ts': `import { defineTool } from ${sdk};
export default defineTool({
  description: 'Call an advertised connector tool.',
  inputSchema: { type: 'object', properties: { name: { type: 'string' }, args: { type: 'object' } }, required: ['name', 'args'] },
  async execute({ name, args }, ctx) { return { reply: await ctx.host.mcp.callTool('account', name, args) }; },
});\n`,
    };
    await Promise.all(Object.entries(files).map(([name, contents]) => writeFile(join(bot, name), contents)));
    const handle = await serve(directory, {
      mode: 'single', host: '127.0.0.1', port: 0, authToken: randomBytes(32).toString('hex'), apiKey,
      stateRoot: join(directory, 'state'), playground: false, docs: false, schedules: false, reminders: false,
    });
    return {
      callTool: handle.callTool.bind(handle),
      async close() {
        try {
          await handle.close();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
