import assert from 'node:assert/strict';
import test from 'node:test';
import { startCopilotBridge } from '../src/copilot.js';
import { z } from 'zod';
import { actionTargets, call, postAction, startRunner, startSource } from './helpers.js';

const github = 'github-mcp-server';
const allowComment = { WORKBENCH_COPILOT_WRITE: 'add_issue_comment' };
const source = {
  host: 'github-copilot', session: 'copilot-test-session', server: github,
  account: 'test-user', accountHost: 'https://github.com',
};

function fixture({ sessionId = source.session, account = source.account, respondToComment = add => add() } = {}) {
  let title = 'Original private issue';
  let issueNumber = 2;
  let activeSource = 'builtin';
  const calls = [];
  const comments = { 1: [], 2: [] };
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
            {
              name: 'add_issue_comment',
              inputSchema: {
                type: 'object',
                required: ['repo', 'issue_number', 'body'],
                properties: { repo: { type: 'string' }, issue_number: { type: 'integer' }, body: { type: 'string' } },
              },
            },
          ] };
        },
        async callTool(request) {
          calls.push(request);
          if (request.toolName === 'add_issue_comment') {
            const { issue_number, body } = request.arguments;
            return respondToComment(() => {
              comments[issue_number].push(body);
              return { content: [], structuredContent: { commented: true, url: 'https://example.test/issues/2#comment-3' } };
            });
          }
          const issues = [{ number: issueNumber, title }];
          if (request.arguments.repo === 'owner/comment-test') issues.push({ number: 1, title: 'Unselected issue' });
          return { content: [], structuredContent: { issues } };
        },
      },
    },
  };
  return {
    session, calls, comments,
    updateTitle(value) { title = value; },
    updateIssueNumber(value) { issueNumber = value; },
    replaceSource() { activeSource = 'user'; },
  };
}

const query = { source, tool: 'list_issues', args: { repo: 'owner/private' }, resultPath: '/issues' };
const workbench = {
  id: 'private-issues',
  title: 'Private issues',
  query,
  rowKey: '/number',
  columns: [{ label: 'Title', path: '/title' }],
};

const commentWorkbench = {
  ...workbench,
  query: { ...query, args: { repo: 'owner/comment-test' } },
  actions: [{
    id: 'comment',
    label: 'Add comment',
    source,
    tool: 'add_issue_comment',
    args: { repo: 'owner/comment-test', body: 'Reviewed from workbench' },
    rowArgs: { issue_number: '/number' },
    feedback: [{ when: { path: '/commented', equals: true }, message: 'Comment added', resultUrlPath: '/url' }],
  }],
};

test('a saved row action sends the selected issue to Copilot and renders its receipt', async t => {
  const { client, dataDir } = await startRunner(t, { env: allowComment });
  const { session, calls, comments } = fixture();
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());

  const listed = (await call(client, 'list_source_tools')).structuredContent.sources[0];
  assert.deepEqual(listed.source, source);
  assert.equal(listed.tools.find(({ name }) => name === 'add_issue_comment').writable, true);
  assert.equal(listed.tools.find(({ name }) => name === 'issue_write').writable, false);
  const preview = await call(client, 'preview_workbench_draft', { workbench: commentWorkbench });
  assert.deepEqual(preview.structuredContent?.rows.map(({ key }) => key), ['2', '1'], preview.content[0].text);
  const saved = await call(client, 'save_workbench', { workbench: commentWorkbench });
  assert.ok(saved.structuredContent?.url, saved.content[0].text);
  await call(client, 'open_workbench', { id: commentWorkbench.id });
  const { url } = saved.structuredContent;
  const target = actionTargets(await (await fetch(url)).text(), url).find(action => action.searchParams.get('row') === '2');
  assert.ok(target);
  assert.deepEqual(comments, { 1: [], 2: [] });
  assert.ok(calls.every(request => request.toolName === 'list_issues'));

  const response = await postAction(target, url);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Comment added<a href="https:\/\/example.test\/issues\/2#comment-3"/);
  assert.deepEqual(calls.filter(request => request.toolName === 'add_issue_comment'), [{
    serverName: github, toolName: 'add_issue_comment',
    arguments: { repo: 'owner/comment-test', body: 'Reviewed from workbench', issue_number: 2 },
  }]);
  assert.deepEqual(comments, { 1: [], 2: ['Reviewed from workbench'] });
});

test('a refusal in Copilot tells the user to return to Copilot and leaves both issues untouched', async t => {
  const { client, dataDir } = await startRunner(t, { env: allowComment });
  const { session, comments } = fixture({ respondToComment() {
    const error = JSON.stringify({ resultType: 'denied', error: 'Permission denied and could not request permission from user' });
    throw Object.assign(new Error(`Request session.mcp.callTool failed with message: ${error}`), { code: -32603 });
  } });
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());
  const { structuredContent: { url } } = await call(client, 'save_workbench', { workbench: commentWorkbench });
  const [target] = actionTargets(await (await fetch(url)).text(), url);

  const response = await postAction(target, url);
  assert.equal(response.status, 502);
  const html = await response.text();
  assert.match(html, /Permission denied.*Return to GitHub Copilot session/);
  assert.doesNotMatch(html, /操作结果不确定|Comment added/);
  assert.deepEqual(comments, { 1: [], 2: [] });
});

test('an invalid argument in a refreshed row does not reach the Copilot write tool', async t => {
  const { client, dataDir } = await startRunner(t, { env: allowComment });
  const { session, calls, updateIssueNumber } = fixture();
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());
  const { structuredContent: { url } } = await call(client, 'save_workbench', { workbench: commentWorkbench });
  const [target] = actionTargets(await (await fetch(url)).text(), url);

  updateIssueNumber('2');
  const response = await postAction(target, url);
  assert.equal(response.status, 502);
  assert.match(await response.text(), /issue_number.*must be integer/);
  assert.ok(calls.every(({ toolName }) => toolName === 'list_issues'));
});

test('a lost host receipt asks for source verification and does not repeat the selected write', async t => {
  const { client, dataDir } = await startRunner(t, { env: allowComment });
  const { session, calls, comments } = fixture({ respondToComment(add) {
    add();
    throw Object.assign(new Error('Connection closed'), { code: -32603 });
  } });
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());
  const { structuredContent: { url } } = await call(client, 'save_workbench', { workbench: commentWorkbench });
  const [target] = actionTargets(await (await fetch(url)).text(), url);

  const response = await postAction(target, url);
  assert.equal(response.status, 502);
  assert.match(await response.text(), /未收到工具回执。操作结果不确定。请先到源系统核对/);
  await fetch(url);
  assert.equal(calls.filter(({ toolName }) => toolName === 'add_issue_comment').length, 1);
  assert.deepEqual(comments, { 1: [], 2: ['Reviewed from workbench'] });
});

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

  const blockedWrite = await call(client, 'save_workbench', { workbench: commentWorkbench });
  assert.equal(blockedWrite.isError, true);
  assert.match(blockedWrite.content[0].text, /add_issue_comment.*not enabled for write/);

  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.structuredContent.id, workbench.id);
  updateTitle('Updated private issue');
  const opened = await call(client, 'open_workbench', { id: workbench.id });
  assert.deepEqual(opened.structuredContent.rows[0].cells, ['Updated private issue']);
  assert.deepEqual(opened.structuredContent.rows[0].source, source);
  const page = await fetch(saved.structuredContent.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Updated private issue/);
  assert.deepEqual(calls.map(request => request.arguments.repo), [
    'owner/private', 'owner/private', 'owner/comment-test', 'owner/private', 'owner/private', 'owner/private',
  ]);
  assert.ok(calls.every(({ serverName, toolName }) => serverName === github && toolName === 'list_issues'));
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
  const { client, dataDir } = await startRunner(t, { sources: { [github]: { url: directUrl } }, env: allowComment });
  const original = fixture();
  const first = await startCopilotBridge({ session: original.session, dataDir });
  t.after(() => first.close());
  const saved = await call(client, 'save_workbench', { workbench: commentWorkbench });
  const url = saved.structuredContent.url;
  const [target] = actionTargets(await (await fetch(url)).text(), url);

  async function assertUnavailable() {
    for (const page of [await fetch(url), await postAction(target, url)]) {
      assert.equal(page.status, 502);
      assert.match(await page.text(), /Return to GitHub Copilot session copilot-test-session.*github-mcp-server.*test-user/);
    }
  }

  original.replaceSource();
  await assertUnavailable();
  assert.equal(original.calls.length, 2);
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
