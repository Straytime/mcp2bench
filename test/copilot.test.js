import assert from 'node:assert/strict';
import test from 'node:test';
import { startCopilotBridge } from '../src/copilot.js';
import { z } from 'zod';
import { call, startRunner, startSource } from './helpers.js';

const github = 'github-mcp-server';
const source = {
  host: 'github-copilot', session: 'copilot-test-session', server: github,
  account: 'test-user', accountHost: 'https://github.com',
};

function fixture({ sessionId = source.session, account = source.account } = {}) {
  let title = 'Original private issue';
  let activeSource = 'builtin';
  const calls = [];
  const session = {
    sessionId,
    rpc: {
      gitHubAuth: { async getStatus() { return { isAuthenticated: true, login: account, host: source.accountHost }; } },
      mcp: {
        async list() {
          return { servers: [{ name: github, source: activeSource, status: 'connected' }] };
        },
        async listTools({ serverName }) {
          assert.equal(serverName, github);
          return { tools: [
            {
              name: 'list_issues', inputSchema: { type: 'object', required: ['repo'], properties: { repo: { type: 'string' } } },
              annotations: { readOnlyHint: true },
            },
            { name: 'issue_write', inputSchema: { type: 'object' } },
          ] };
        },
        async callTool(request) {
          calls.push(request);
          return { content: [], structuredContent: { issues: [{ number: 2, title }] } };
        },
      },
    },
  };
  return { session, calls, updateTitle(value) { title = value; }, replaceSource() { activeSource = 'user'; } };
}

const query = { source, tool: 'list_issues', args: { repo: 'owner/private' }, resultPath: '/issues' };
const workbench = {
  id: 'private-issues',
  title: 'Private issues',
  query,
  rowKey: '/number',
  columns: [{ label: 'Title', path: '/title' }],
};

test('Copilot discovery, preview and saving reuse the active MCP, and both views read current data', async t => {
  const { client, dataDir } = await startRunner(t);
  const { session, calls, updateTitle } = fixture();
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());

  const listed = (await call(client, 'list_source_tools')).structuredContent.sources[0];
  assert.deepEqual(listed.source, source);
  assert.deepEqual(listed.tools[0].inputSchema.required, ['repo']);
  assert.equal(listed.tools[0].readable, true);

  const preview = await call(client, 'preview_source_tool', query);
  assert.deepEqual(preview.structuredContent.value, { issues: [{ number: 2, title: 'Original private issue' }] });
  const draft = await call(client, 'preview_workbench_draft', { workbench });
  assert.deepEqual(draft.structuredContent.rows, [{ key: '2', cells: ['Original private issue'] }]);

  const blocked = await call(client, 'preview_source_tool', { source, tool: 'issue_write' });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /issue_write.*not enabled for read/);

  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.structuredContent.id, workbench.id);
  updateTitle('Updated private issue');
  const opened = await call(client, 'open_workbench', { id: workbench.id });
  assert.deepEqual(opened.structuredContent.rows[0].cells, ['Updated private issue']);
  assert.deepEqual(opened.structuredContent.rows[0].source, source);
  const page = await fetch(saved.structuredContent.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Updated private issue/);
  assert.deepEqual(calls, Array.from({ length: 5 }, () => ({
    serverName: github, toolName: 'list_issues', arguments: { repo: 'owner/private' },
  })));
});


test('a saved Copilot source cannot switch to another connection, account or session', async t => {
  let directCalls = 0;
  const directUrl = await startSource(t, mcp => {
    mcp.registerTool('list_issues', {
      inputSchema: { repo: z.string() }, annotations: { readOnlyHint: true },
    }, () => {
      directCalls++;
      return { content: [], structuredContent: { issues: [{ number: 2, title: 'Different source' }] } };
    });
  });
  const { client, dataDir } = await startRunner(t, { sources: { [github]: { url: directUrl } } });
  const original = fixture();
  const first = await startCopilotBridge({ session: original.session, dataDir });
  t.after(() => first.close());
  const saved = await call(client, 'save_workbench', { workbench });
  const url = saved.structuredContent.url;

  async function assertUnavailable() {
    const page = await fetch(url);
    assert.equal(page.status, 502);
    assert.match(await page.text(), /Return to GitHub Copilot session copilot-test-session.*github-mcp-server.*test-user/);
  }

  original.replaceSource();
  await assertUnavailable();
  assert.equal(original.calls.length, 1);
  await first.close();
  await assertUnavailable();

  for (const options of [{ sessionId: 'new-session' }, { account: 'other-user' }]) {
    const alternate = fixture(options);
    const replacement = await startCopilotBridge({ session: alternate.session, dataDir });
    try {
      await assertUnavailable();
      assert.equal(alternate.calls.length, 0);
    } finally {
      await replacement.close();
    }
  }

  assert.equal(directCalls, 0);
});
