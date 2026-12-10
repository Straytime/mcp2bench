import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { startCopilotBridge } from '../src/copilot.js';
import { z } from 'zod';
import { actionTargets, call, postAction, startRunner, startSource, stop, writeSavedFixture } from './helpers.js';

const github = 'github-mcp-server';
const allowComment = { WORKBENCH_COPILOT_WRITE: 'add_issue_comment' };
const legacySource = {
  host: 'github-copilot',
  session: 'copilot-test-session',
  server: github,
  account: 'test-user',
  accountHost: 'https://github.com',
};

function fixture({
  sessionId = 'copilot-test-session', account = 'test-user', accountHost = 'https://github.com',
  respondToComment = add => add(), unrelatedServerOffline = false,
} = {}) {
  let title = 'Original private issue';
  let issueNumber = 2;
  let activeSource = 'builtin';
  const calls = [];
  const comments = { 1: [], 2: [] };
  const session = {
    sessionId,
    rpc: {
      gitHubAuth: { async getStatus() { return { isAuthenticated: true, login: account, host: accountHost }; } },
      mcp: {
        async list() {
          if (unrelatedServerOffline) throw new Error('An unrelated MCP server could not start');
          return { servers: [{ name: github, source: activeSource, status: 'connected' }] };
        },
        async listConfigured() {
          return { servers: activeSource === 'builtin' ? [] : [{ name: github, source: activeSource, enabled: true }] };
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
              return { content: [], structuredContent: { commented: true, url: `https://example.test/issues/${issue_number}#comment-3` } };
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

function issuesWorkbench(source, id = 'private-issues') {
  return {
    id,
    title: 'Private issues',
    query: { source, tool: 'list_issues', args: { repo: 'owner/private' }, resultPath: '/issues' },
    rowKey: '/number',
    columns: [{ label: 'Title', path: '/title' }],
  };
}

function commentWorkbench(source, id) {
  const workbench = issuesWorkbench(source, id);
  return {
    ...workbench,
    query: { ...workbench.query, args: { repo: 'owner/comment-test' } },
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
}

async function discover(client) {
  return (await call(client, 'list_source_tools')).structuredContent.sources;
}

test('source discovery reports an outdated Copilot extension while listing current connections', async t => {
  const { client, dataDir } = await startRunner(t);
  const socketPath = join(dataDir, 'legacy.sock');
  const legacyBridge = createServer((request, response) => {
    const reply = request.url === '/list'
      ? { value: [legacySource] }
      : { error: { message: 'The saved GitHub MCP connection is unavailable.' } };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(reply));
  });
  t.after(() => stop(legacyBridge));
  const listening = once(legacyBridge, 'listening');
  legacyBridge.listen(socketPath);
  await listening;
  const endpoints = join(dataDir, 'copilot-sockets');
  await mkdir(endpoints);
  const endpoint = createHash('sha256').update(legacySource.session).digest('hex');
  await writeFile(join(endpoints, endpoint), socketPath);

  const { session } = fixture({ sessionId: 'current-session', account: 'current-user' });
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());

  const listed = await discover(client);
  assert.equal(listed.length, 2);
  const current = listed.find(entry => entry.tools);
  assert.match(current.label, /GitHub Copilot.*current-user/);
  assert.ok(current.tools.some(tool => tool.name === 'list_issues'));
  const outdated = listed.find(entry => entry.error);
  assert.match(outdated.error, /Resume the original GitHub Copilot session.*updated.*extension/);
  assert.deepEqual(outdated, {
    source: { adapter: 'github-copilot', id: outdated.source.id },
    label: 'GitHub Copilot',
    error: outdated.error,
  });
  assert.match(outdated.source.id, /^[a-f0-9]{64}\.[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(listed), /copilot-test-session|test-user/);
});

test('a legacy Copilot workbench approves the selected row and upgrades only when explicitly saved', async t => {
  const { client, dataDir, url: runnerUrl } = await startRunner(t, { env: allowComment });
  const workbench = commentWorkbench(legacySource);
  const filename = await writeSavedFixture(dataDir, workbench);
  const original = await readFile(filename, 'utf8');
  const url = new URL('/workbenches/' + workbench.id, runnerUrl).href;
  const approvalRequested = Promise.withResolvers();
  const approval = Promise.withResolvers();
  const { session, calls, comments } = fixture({ respondToComment(add) {
    approvalRequested.resolve();
    return approval.promise.then(add);
  } });
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());

  const page = await fetch(url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Original private issue/);
  assert.match(html, /Unselected issue/);
  const target = actionTargets(html, url).find(action => action.searchParams.get('row') === '2');
  assert.ok(target);
  const opened = await call(client, 'open_workbench', { id: workbench.id });
  assert.equal(opened.structuredContent?.url, url, opened.content[0].text);
  const { source } = opened.structuredContent.rows[0];
  const [listed] = await discover(client);
  assert.deepEqual(source, listed.source);
  assert.equal(await readFile(filename, 'utf8'), original);

  const submitted = postAction(target, url);
  try {
    await Promise.race([approvalRequested.promise, submitted.then(response =>
      assert.fail(`The row action returned HTTP ${response.status} before requesting approval.`))]);
    assert.deepEqual(comments, { 1: [], 2: [] });
    assert.deepEqual(calls.filter(request => request.toolName === 'add_issue_comment'), [{
      serverName: github, toolName: 'add_issue_comment',
      arguments: { repo: 'owner/comment-test', body: 'Reviewed from workbench', issue_number: 2 },
    }]);
  } finally {
    approval.resolve();
  }
  const receipt = await submitted;
  assert.equal(receipt.status, 200);
  assert.match(await receipt.text(), /Comment added<a href="https:\/\/example.test\/issues\/2#comment-3"/);
  assert.deepEqual(comments, { 1: [], 2: ['Reviewed from workbench'] });
  assert.equal(await readFile(filename, 'utf8'), original);

  const updated = commentWorkbench(source, workbench.id);
  const saved = await call(client, 'save_workbench', { workbench: updated });
  assert.equal(saved.structuredContent?.url, url, saved.content[0].text);
  const definition = JSON.parse(await readFile(filename, 'utf8'));
  assert.deepEqual(definition, updated);
  assert.doesNotMatch(JSON.stringify(definition), /copilot-test-session/);
  const reopened = await fetch(url);
  assert.equal(reopened.status, 200);
  assert.match(await reopened.text(), /Original private issue/);
  assert.deepEqual(comments, { 1: [], 2: ['Reviewed from workbench'] });
});

test('a discovered host reference binds the saved query and selected row action to Copilot', async t => {
  const { client, dataDir } = await startRunner(t, { env: allowComment });
  const { session, calls, comments } = fixture({ unrelatedServerOffline: true });
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());

  const [listed] = await discover(client);
  assert.deepEqual(Object.keys(listed.source).sort(), ['adapter', 'id']);
  assert.equal(listed.source.adapter, 'github-copilot');
  assert.equal(typeof listed.source.id, 'string');
  assert.doesNotMatch(JSON.stringify(listed), /copilot-test-session/);
  assert.match(listed.label, /GitHub Copilot.*test-user/);
  assert.equal(listed.tools.find(({ name }) => name === 'add_issue_comment').writable, true);
  assert.equal(listed.tools.find(({ name }) => name === 'issue_write').writable, false);
  const workbench = commentWorkbench(listed.source);
  const { source, tool, args } = workbench.query;
  const sourcePreview = await call(client, 'preview_source_tool', { source, tool, args });
  assert.equal(sourcePreview.structuredContent?.value.issues[0].number, 2, sourcePreview.content[0].text);
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.deepEqual(preview.structuredContent?.rows.map(({ key }) => key), ['2', '1'], preview.content[0].text);
  const saved = await call(client, 'save_workbench', { workbench });
  assert.ok(saved.structuredContent?.url, saved.content[0].text);
  const definition = JSON.parse(await readFile(join(dataDir, 'workbenches', workbench.id + '.json'), 'utf8'));
  assert.deepEqual(definition.query.source, listed.source);
  assert.deepEqual(definition.actions[0].source, listed.source);
  const opened = await call(client, 'open_workbench', { id: workbench.id });
  assert.deepEqual(opened.structuredContent.rows[0].source, listed.source);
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

for (const { label, message, fields, detail } of [
  {
    label: 'reports invalid parameters',
    message: 'Repository is archived', fields: { code: -32602 }, detail: /Repository is archived/,
  },
  {
    label: 'forwards an MCP rejection',
    message: 'Request session.mcp.callTool failed with message: McpError: MCP error -32090: Repository is archived',
    fields: { code: -32603 }, detail: /Repository is archived/,
  },
  {
    label: 'denies permission',
    message: 'Permission denied and could not request permission from user',
    fields: { code: -32603, data: { category: 'permission' } }, detail: /Permission denied/,
  },
  {
    label: 'reports that the user rejected the call',
    message: 'Request session.mcp.callTool failed with message: {"resultType":"rejected","error":"The user rejected this tool call."}',
    fields: { code: -32603 }, detail: /The user rejected this tool call/,
  },
]) {
  test(`a saved row action leaves both issues untouched when Copilot ${label}`, async t => {
    const { client, dataDir } = await startRunner(t, { env: allowComment });
    const { session, comments } = fixture({ respondToComment() {
      throw Object.assign(new Error(message), fields);
    } });
    const bridge = await startCopilotBridge({ session, dataDir });
    t.after(() => bridge.close());
    const [{ source }] = await discover(client);
    const { structuredContent: { url } } = await call(client, 'save_workbench', { workbench: commentWorkbench(source) });
    const [target] = actionTargets(await (await fetch(url)).text(), url);

    const response = await postAction(target, url);
    assert.equal(response.status, 502);
    const html = await response.text();
    assert.match(html, detail);
    assert.match(html, /Return to the original GitHub Copilot session/);
    assert.doesNotMatch(html, /操作结果不确定|Comment added/);
    assert.deepEqual(comments, { 1: [], 2: [] });
  });
}

test('an invalid argument in a refreshed row does not reach the Copilot write tool', async t => {
  const { client, dataDir } = await startRunner(t, { env: allowComment });
  const { session, calls, updateIssueNumber } = fixture();
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());
  const [{ source }] = await discover(client);
  const { structuredContent: { url } } = await call(client, 'save_workbench', { workbench: commentWorkbench(source) });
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
    const message = 'Request session.mcp.callTool failed with message: MCP request failed: Transport send error';
    throw Object.assign(new Error(message), { code: -32603 });
  } });
  const bridge = await startCopilotBridge({ session, dataDir });
  t.after(() => bridge.close());
  const [{ source }] = await discover(client);
  const { structuredContent: { url } } = await call(client, 'save_workbench', { workbench: commentWorkbench(source) });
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

  const [{ source, tools }] = await discover(client);
  assert.deepEqual(tools[0].inputSchema.required, ['repo']);
  assert.equal(tools[0].readable, true);

  const workbench = issuesWorkbench(source);
  const { tool, args } = workbench.query;
  const preview = await call(client, 'preview_source_tool', { source, tool, args });
  assert.deepEqual(preview.structuredContent.value, { issues: [{ number: 2, title: 'Original private issue' }] });
  const draft = await call(client, 'preview_workbench_draft', { workbench });
  assert.deepEqual(draft.structuredContent.rows, [{ key: '2', cells: ['Original private issue'] }]);

  const blocked = await call(client, 'preview_source_tool', { source, tool: 'issue_write' });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /issue_write.*not enabled for read/);

  const blockedWrite = await call(client, 'save_workbench', { workbench: commentWorkbench(source) });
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

test('two saved workbenches read and write through their own simultaneously online Copilot sessions', async t => {
  const { client, dataDir } = await startRunner(t, { env: allowComment });
  const first = fixture();
  first.updateTitle('First session private issue');
  const firstBridge = await startCopilotBridge({ session: first.session, dataDir });
  t.after(() => firstBridge.close());
  const [{ source: firstSource }] = await discover(client);
  const firstWorkbench = commentWorkbench(firstSource);
  const firstSaved = await call(client, 'save_workbench', { workbench: firstWorkbench });
  const firstUrl = firstSaved.structuredContent.url;

  const second = fixture({ sessionId: 'second-session' });
  second.updateTitle('Second session private issue');
  const secondBridge = await startCopilotBridge({ session: second.session, dataDir });
  let secondUrl, secondTarget;
  try {
    const listed = await discover(client);
    assert.equal(listed.length, 2);
    const secondSource = listed.find(({ source }) => source.id !== firstSource.id)?.source;
    assert.ok(secondSource);
    assert.ok(listed.every(item => item.tools.some(tool => tool.name === 'list_issues')));

    const secondWorkbench = commentWorkbench(secondSource, 'second-workbench');
    const secondSaved = await call(client, 'save_workbench', { workbench: secondWorkbench });
    secondUrl = secondSaved.structuredContent.url;
    for (const [id, url, title] of [
      [firstWorkbench.id, firstUrl, 'First session private issue'],
      [secondWorkbench.id, secondUrl, 'Second session private issue'],
    ]) {
      const opened = await call(client, 'open_workbench', { id });
      assert.deepEqual(opened.structuredContent.rows[0].cells, [title]);
      assert.ok((await (await fetch(url)).text()).includes(title));
    }

    const [firstTarget] = actionTargets(await (await fetch(firstUrl)).text(), firstUrl);
    [, secondTarget] = actionTargets(await (await fetch(secondUrl)).text(), secondUrl);
    const firstReceipt = await postAction(firstTarget, firstUrl);
    assert.equal(firstReceipt.status, 200);
    assert.match(await firstReceipt.text(), /Comment added.*issues\/2#comment-3/);
    assert.deepEqual(first.comments, { 1: [], 2: ['Reviewed from workbench'] });
    assert.deepEqual(second.comments, { 1: [], 2: [] });

    const secondReceipt = await postAction(secondTarget, secondUrl);
    assert.equal(secondReceipt.status, 200);
    assert.match(await secondReceipt.text(), /Comment added.*issues\/1#comment-3/);
    assert.deepEqual(first.comments, { 1: [], 2: ['Reviewed from workbench'] });
    assert.deepEqual(second.comments, { 1: ['Reviewed from workbench'], 2: [] });
  } finally {
    await secondBridge.close();
  }

  const listed = await discover(client);
  assert.deepEqual(listed.map(item => item.source), [firstSource]);
  const unavailable = await postAction(secondTarget, secondUrl);
  assert.equal(unavailable.status, 502);
  assert.match(await unavailable.text(), /Return to the original GitHub Copilot session/);
  assert.deepEqual(first.comments, { 1: [], 2: ['Reviewed from workbench'] });
  first.updateTitle('First session still online');
  const opened = await call(client, 'open_workbench', { id: firstWorkbench.id });
  assert.deepEqual(opened.structuredContent.rows[0].cells, ['First session still online']);
  const page = await fetch(firstUrl);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /First session still online/);
});

for (const legacy of [false, true]) {
  test(`a ${legacy ? 'legacy' : 'current'} Copilot source cannot switch to another connection, identity or session`, async t => {
    let directCalls = 0;
    const directUrl = await startSource(t, mcp => {
      mcp.registerTool('list_issues', {
        inputSchema: { repo: z.string() }, annotations: { readOnlyHint: true },
      }, () => {
        directCalls++;
        return { content: [], structuredContent: { issues: [{ number: 2, title: 'Different source' }] } };
      });
    });
    const { client, dataDir, url: runnerUrl } = await startRunner(t, { sources: { [github]: { url: directUrl } }, env: allowComment });
    const original = fixture();
    const first = await startCopilotBridge({ session: original.session, dataDir });
    t.after(() => first.close());
    const workbench = commentWorkbench(legacySource);
    const url = new URL('/workbenches/' + workbench.id, runnerUrl).href;
    if (legacy) {
      await writeSavedFixture(dataDir, workbench);
    } else {
      const listed = await discover(client);
      const { source } = listed.find(({ source }) => source.adapter === 'github-copilot');
      const saved = await call(client, 'save_workbench', { workbench: commentWorkbench(source) });
      assert.equal(saved.structuredContent?.url, url, saved.content[0].text);
    }
    const firstPage = await fetch(url);
    assert.equal(firstPage.status, 200);
    const [target] = actionTargets(await firstPage.text(), url);
    assert.ok(target);

    async function assertUnavailable() {
      for (const page of [await fetch(url), await postAction(target, url)]) {
        assert.equal(page.status, 502);
        const body = await page.text();
        assert.match(body, /Return to the original GitHub Copilot session.*preview and save the workbench with the new source/);
        assert.doesNotMatch(body, /copilot-test-session/);
      }
    }

    const originalCalls = original.calls.length;
    original.replaceSource();
    await assertUnavailable();
    assert.equal(original.calls.length, originalCalls);
    await first.close();
    await assertUnavailable();

    for (const options of [{ sessionId: 'new-session' }, { account: 'other-user' }, { accountHost: 'https://github.example' }]) {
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
}
