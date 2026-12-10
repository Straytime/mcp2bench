import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceConnectionError } from './source-connections.js';

const backendUrl = 'https://api2.cursor.sh';
const loginHosts = new Set(['cursor.com', 'www.cursor.com', 'grok.com', 'www.grok.com']);
const needsSignIn = 'Connect your Cursor account or use the direct MCP connection.';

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
  let storeType;
  const getSdk = () => sdk ?? (provider ??= loadSdk());
  const directory = join(dataDir, 'cursor');
  const preferredAccountFile = join(directory, 'active-account');
  const accountFilename = id => `account-${id}.json`;
  async function store(filename) {
    const FileCredentialStore = await (storeType ??= import('@cursor/sdk').then(sdk => sdk.FileCredentialStore));
    return new FileCredentialStore(join(directory, filename));
  }
  async function savedKey(filename) {
    const saved = await (await store(filename)).load();
    if (saved && saved.apiKeyExpiresAtMs > Date.now()) return saved.apiKey;
  }
  async function preferredAccountId() {
    try {
      return Number(await readFile(preferredAccountFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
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
    return new SourceConnectionError(source, detail, connectionUrl(source.source));
  }

  async function identify(source, sdk, explicitKey) {
    const bound = source.credential?.type === 'cursor' ? source.credential.account.id : undefined;
    const preferred = bound ?? (explicitKey ? undefined : await preferredAccountId());
    const candidates = explicitKey ? [() => explicitKey] : [
      () => Number.isSafeInteger(preferred) ? savedKey(accountFilename(preferred)) : undefined,
      () => savedKey('auth.json'), // Existing runners used a single file.
      () => sdk.ambientKey(),
    ];
    let mismatched = false;
    for (const candidate of candidates) {
      try {
        const apiKey = await candidate();
        if (!apiKey) continue;
        const user = await sdk.identify({ apiKey });
        if (!Number.isSafeInteger(user?.userId)) continue;
        if (bound === undefined || bound === user.userId) {
          return { apiKey, account: { id: user.userId, email: user.userEmail } };
        }
        mismatched = true;
      } catch {
        // SDK errors can contain credential or account transport details.
      }
    }
    if (mismatched) {
      throw reconnect(source, 'Cursor account changed. Sign in to the original account or request a new source.');
    }
    throw reconnect(source, needsSignIn);
  }

  async function discover(source, explicitKey) {
    let sdk;
    try {
      sdk = await getSdk();
    } catch {
      throw reconnect(source, needsSignIn);
    }
    const { apiKey, account } = await identify(source, sdk, explicitKey);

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
    async saveLogin({ apiKey, apiKeyExpiresAtMs, email }, account) {
      await (await store(accountFilename(account.id))).save({
        version: 1, backendUrl, apiKey, apiKeyExpiresAtMs, email, createdAtMs: Date.now(),
      });
      await writeFile(preferredAccountFile, String(account.id), { mode: 0o600 });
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
