import assert from 'node:assert/strict';
import test from 'node:test';
import { CallToolRequestSchema, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import { actionTargets, call, postAction, startRunner, startSource, writeSavedFixture } from './helpers.js';

const workbench = {
  id: 'failed-builds',
  title: '失败构建',
  query: { source: 'ci', tool: 'list_builds' },
  rowKey: '/id',
  columns: [{ label: '原构建', path: '/url', type: 'link' }],
  actions: [{
    id: 'create-issue',
    label: '创建排查单',
    source: 'ci',
    tool: 'create_issue',
    args: { owner: 'support', repo: 'incident-log', title: '构建失败' },
    rowArgs: { body: '/url' },
    resultUrlPath: '/url',
  }],
};

const feedbackWorkbench = {
  ...workbench,
  actions: [{
    ...workbench.actions[0],
    feedback: [{ when: { path: '/created', equals: true }, message: '已创建排查单' }],
  }],
};

const customWorkbench = {
  ...workbench,
  custom: { html: '<textarea></textarea>', js: 'bench.subscribe(() => {});' },
  actions: [{
    ...workbench.actions[0],
    args: { owner: 'support', repo: 'incident-log' },
    rowArgs: { title: '/url' },
    inputArgs: ['body'],
  }],
};

async function startBuildWorkbench(t, { enableWrite = true, createIssue, outputSchema, rpcError, token } = {}) {
  let builds = [
    { id: 42, url: 'https://builds.example/runs/42' },
    { id: 43, url: 'https://builds.example/runs/43' },
  ];
  const writes = [];
  const sourceUrl = await startSource(t, (mcp, disconnect) => {
    const listBuilds = () => ({
      content: [{ type: 'text', text: JSON.stringify(builds) }],
    });
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, listBuilds);
    mcp.registerTool('create_issue', {
      inputSchema: { owner: z.string(), repo: z.string(), title: z.string(), body: z.string().min(2), priority: z.number().optional() },
      outputSchema,
    }, args => {
      writes.push(args);
      return createIssue?.(disconnect) ?? { content: [{
        type: 'text',
        text: JSON.stringify({ id: 7, url: 'https://github.com/support/incident-log/issues/7' }),
      }] };
    });
    if (rpcError) {
      mcp.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        if (params.name === 'list_builds') return listBuilds();
        writes.push(params.arguments);
        throw rpcError;
      });
    }
  }, { token });
  const runner = await startRunner(t, {
    sources: { ci: {
      url: sourceUrl,
      ...(enableWrite && { write: ['create_issue'] }),
      ...(token && { headers: { Authorization: 'Bearer ${TEST_CI_TOKEN}' } }),
    } },
    ...(token && { env: { TEST_CI_TOKEN: token } }),
  });
  return { ...runner, writes, setBuilds: rows => { builds = rows; } };
}

function rowAction(page, pageUrl, rowKey) {
  return actionTargets(page, pageUrl).find(target => target.searchParams.get('row') === rowKey);
}

test('a host can reserve a required text argument for the custom view without writing', async t => {
  const { client, writes } = await startBuildWorkbench(t);
  for (const tool of ['preview_workbench_draft', 'save_workbench']) {
    const result = await call(client, tool, { workbench: customWorkbench });
    assert.equal(result.isError, undefined, result.content[0].text);
  }
  const { structuredContent } = await call(client, 'get_workbench', { id: customWorkbench.id });
  assert.deepEqual(structuredContent.workbench.actions[0].inputArgs, ['body']);
  assert.deepEqual(writes, []);
});

test('preview and save locate conflicting, missing and non-text input arguments', async t => {
  const { client, writes, setBuilds } = await startBuildWorkbench(t);
  const [action] = customWorkbench.actions;
  for (const [changes, error] of [
    [{ inputArgs: ['body', 'body'] }, /inputArgs.*body/],
    [{ inputArgs: ['body', 'repo'] }, /inputArgs.*repo/],
    [{ inputArgs: ['body', 'title'] }, /inputArgs.*title/],
    [{ rowArgs: { title: '/url', owner: '/id' } }, /rowArgs.*owner/],
    [{ inputArgs: ['body', 'missing'] }, /inputArgs.*missing/],
    [{ inputArgs: ['body', 'priority'] }, /inputArgs.*priority/],
    [{ args: { repo: 'incident-log' } }, /required property 'owner'/],
  ]) {
    const draft = { ...customWorkbench, actions: [{ ...action, ...changes }] };
    for (const tool of ['preview_workbench_draft', 'save_workbench']) {
      const result = await call(client, tool, { workbench: draft });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, error);
    }
  }
  const invalid = await call(client, 'save_workbench', { workbench: { ...customWorkbench, custom: undefined } });
  assert.match(invalid.content[0].text, /inputArgs.*custom/);
  setBuilds([]);
  const missing = await call(client, 'save_workbench', {
    workbench: { ...customWorkbench, actions: [{ ...action, args: { repo: 'incident-log' } }] },
  });
  assert.match(missing.content[0].text, /required property 'owner'/);
  assert.deepEqual(writes, []);
});

test('a reviewed action submits only the declared text, fixed values and current row to its saved source', async t => {
  const { client, writes, setBuilds } = await startBuildWorkbench(t);
  const { structuredContent: saved } = await call(client, 'save_workbench', { workbench: customWorkbench });
  const target = saved.url + '/actions/create-issue?row=42';
  const review = {
    id: 'create-issue', label: '创建排查单', source: 'ci', tool: 'create_issue', key: '42',
    args: { owner: 'support', repo: 'incident-log', title: 'https://builds.example/runs/42' },
  };
  const inputs = { body: 'Please investigate' };
  const submit = request => fetch(target, {
    method: 'POST', headers: { Origin: new URL(saved.url).origin },
    body: new URLSearchParams({ request: JSON.stringify(request) }),
  });
  const result = await submit({ review, inputs });
  assert.equal(result.status, 200, await result.text());
  assert.deepEqual(writes, [{ ...review.args, body: 'Please investigate' }]);

  for (const invalid of [{}, { body: 'a' }, { body: 42 }, { ...inputs, repo: 'other' }, { ...inputs, title: 'other' }]) {
    const rejected = await submit({ review, inputs: invalid });
    assert.equal(rejected.ok, false);
    assert.match(await rejected.text(), /body|repo|title/);
  }
  for (const changed of [{ key: '43' }, { source: 'other' }, { tool: 'other' }]) {
    const stale = await submit({ review: { ...review, ...changed }, inputs });
    assert.equal(stale.status, 409);
  }
  setBuilds([{ id: 42, url: 'https://builds.example/runs/42?new' }]);
  const changed = await submit({ review, inputs });
  assert.equal(changed.status, 409);
  assert.match(await changed.text(), /重新核对/);
  setBuilds([]);
  assert.equal((await submit({ review, inputs })).status, 409);
  assert.equal(writes.length, 1);
});

test('a saved feedback workbench reports the selected update and then zero updated records', async t => {
  const records = [
    { feedback_id: 41, review_state: 'pending' },
    { feedback_id: 42, review_state: 'pending' },
  ];
  const writes = [];
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('list_feedback', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(records) }],
    }));
    mcp.registerTool('mark_reviewed', { inputSchema: { feedback_id: z.number() } }, args => {
      writes.push(args);
      const record = records.find(record => record.feedback_id === args.feedback_id);
      const rows = record?.review_state === 'pending' ? [record] : [];
      for (const row of rows) row.review_state = 'reviewed';
      return {
        content: [],
        structuredContent: { success: true, data: { statements: [{ rows, count: rows.length }] } },
      };
    });
  });
  const { client } = await startRunner(t, { sources: { db: { url: sourceUrl, write: ['mark_reviewed'] } } });
  const reviewWorkbench = {
    id: 'feedback-review',
    title: '反馈复核',
    query: { source: 'db', tool: 'list_feedback' },
    rowKey: '/feedback_id',
    columns: [{ label: '编号', path: '/feedback_id' }, { label: '状态', path: '/review_state' }],
    actions: [{
      id: 'mark-reviewed',
      label: '标记已复核',
      source: 'db',
      tool: 'mark_reviewed',
      rowArgs: { feedback_id: '/feedback_id' },
      feedback: [
        { when: { path: '/data/statements/0/rows/0/review_state', equals: 'reviewed' }, message: '已复核' },
        { when: { path: '/data/statements/0/count', equals: '0' }, message: '收到字符串计数' },
        { when: { path: '/data/statements/0/count', equals: 0 }, message: '本次未更新记录' },
        { when: { path: '/success', equals: true }, message: '收到通用成功标记' },
      ],
    }],
  };

  const preview = await call(client, 'preview_workbench_draft', { workbench: reviewWorkbench });
  assert.deepEqual(preview.structuredContent?.actions, [{ id: 'mark-reviewed', label: '标记已复核' }], preview.content[0].text);
  const saved = await call(client, 'save_workbench', { workbench: reviewWorkbench });
  assert.ok(saved.structuredContent?.url, saved.content[0].text);
  const { url } = saved.structuredContent;
  const target = rowAction(await (await fetch(url)).text(), url, '42');
  assert.ok(target);
  assert.deepEqual(writes, []);

  const updated = await postAction(target, url);
  assert.equal(updated.status, 200);
  const updatedPage = await updated.text();
  assert.match(updatedPage, /<p>已复核<\/p>/);
  assert.doesNotMatch(updatedPage, /收到通用成功标记|查看结果/);
  assert.match(updatedPage, /href="\/workbenches\/feedback-review">返回反馈复核/);

  const repeated = await postAction(target, url);
  assert.equal(repeated.status, 200);
  const repeatedPage = await repeated.text();
  assert.match(repeatedPage, /<p>本次未更新记录<\/p>/);
  assert.doesNotMatch(repeatedPage, /收到通用成功标记|收到字符串计数/);
  assert.deepEqual(writes, [{ feedback_id: 42 }, { feedback_id: 42 }]);

  const reopened = await (await fetch(url)).text();
  assert.match(reopened, /<td>41<\/td><td>pending<\/td>/);
  assert.match(reopened, /<td>42<\/td><td>reviewed<\/td>/);
});

test('a saved string source discovers and writes through authorized HTTP MCP without a chat session', async t => {
  const { client, url: runnerUrl, dataDir, writes, setBuilds } = await startBuildWorkbench(t, { token: 'test-token' });
  await writeSavedFixture(dataDir, workbench);
  const url = new URL('/workbenches/' + workbench.id, runnerUrl).href;

  const listing = await call(client, 'list_source_tools');
  const [{ source, tools }] = listing.structuredContent.sources;
  assert.equal(source, 'ci');
  assert.equal(tools.find(tool => tool.name === 'list_builds').readable, true);
  assert.equal(tools.find(tool => tool.name === 'create_issue').writable, true);
  const result = await call(client, 'preview_source_tool', { source, tool: 'list_builds' });
  assert.deepEqual(result.structuredContent?.value, [
    { id: 42, url: 'https://builds.example/runs/42' },
    { id: 43, url: 'https://builds.example/runs/43' },
  ], result.content[0].text);
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.deepEqual(preview.structuredContent?.actions, [{ id: 'create-issue', label: '创建排查单' }], preview.content[0].text);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /创建排查单/);
  assert.match(html, /href="https:\/\/builds.example\/runs\/42"/);
  assert.match(html, /href="https:\/\/builds.example\/runs\/43"/);
  const target = rowAction(html, url, '43');
  assert.ok(target);
  assert.deepEqual(writes, []);

  setBuilds([
    { id: 43, url: 'https://builds.example/runs/43?updated=1' },
    { id: 42, url: 'https://builds.example/runs/42' },
  ]);
  const clicked = await postAction(target, url);
  assert.equal(clicked.status, 200);
  assert.match(await clicked.text(), /href="https:\/\/github\.com\/support\/incident-log\/issues\/7"/);
  const selectedIssue = {
    owner: 'support', repo: 'incident-log', title: '构建失败', body: 'https://builds.example/runs/43?updated=1',
  };
  assert.deepEqual(writes, [selectedIssue]);

  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.structuredContent?.url, url, saved.content[0].text);
  await client.close();
  const reopened = await fetch(url);
  assert.equal(reopened.status, 200);
  assert.match(await reopened.text(), /href="https:\/\/builds.example\/runs\/43\?updated=1"/);
  assert.deepEqual(writes, [selectedIssue]);
});

test('draft and save reject a write tool that the runner did not explicitly enable', async t => {
  const { client, writes } = await startBuildWorkbench(t, { enableWrite: false });
  for (const tool of ['preview_workbench_draft', 'save_workbench']) {
    const result = await call(client, tool, { workbench });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /create_issue.*not enabled for write/);
  }
  assert.deepEqual((await call(client, 'list_workbenches')).structuredContent, { workbenches: [] });
  assert.deepEqual(writes, []);
});

test('a workbench action requires a stable row key and valid row bindings', async t => {
  const { client, writes } = await startBuildWorkbench(t);
  const missingKey = { ...workbench, rowKey: undefined };
  const result = await call(client, 'save_workbench', { workbench: missingKey });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /stable rowKey/);

  const missingField = { ...workbench, actions: [{ ...workbench.actions[0], rowArgs: { body: '/missing' } }] };
  const preview = await call(client, 'preview_workbench_draft', { workbench: missingField });
  assert.equal(preview.isError, true);
  assert.match(preview.content[0].text, /创建排查单.*\/missing/);
  assert.deepEqual(writes, []);
});

test('draft and save reject missing or invalid feedback rules without executing the action', async t => {
  const { client, writes } = await startBuildWorkbench(t);
  const rule = feedbackWorkbench.actions[0].feedback[0];
  for (const [feedback, error] of [
    [undefined, /Provide feedback rules or resultUrlPath/],
    [[], /actions\[0\]\.feedback/],
    [[{ ...rule, when: { path: 'created', equals: true } }], /feedback\[0\]\.when\.path/],
    [[{ ...rule, when: { path: '/created', equals: { value: true } } }], /feedback\[0\]\.when\.equals/],
    [[{ ...rule, message: '  ' }], /feedback\[0\]\.message/],
    [[{ ...rule, resultUrlPath: 'url' }], /feedback\[0\]\.resultUrlPath/],
  ]) {
    const invalid = {
      ...feedbackWorkbench,
      actions: [{ ...feedbackWorkbench.actions[0], resultUrlPath: undefined, feedback }],
    };
    for (const tool of ['preview_workbench_draft', 'save_workbench']) {
      const result = await call(client, tool, { workbench: invalid });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, error);
    }
  }
  assert.deepEqual((await call(client, 'list_workbenches')).structuredContent, { workbenches: [] });
  assert.deepEqual(writes, []);
});

test('invalid action arguments are rejected without replacing the saved workbench', async t => {
  const { client, writes } = await startBuildWorkbench(t);
  const saved = await call(client, 'save_workbench', { workbench });
  assert.ok(saved.structuredContent?.url, saved.content[0].text);
  const { url } = saved.structuredContent;

  const invalid = {
    ...workbench,
    actions: [{
      ...workbench.actions[0],
      args: { owner: 'support', title: '构建失败' },
    }],
  };
  for (const tool of ['preview_workbench_draft', 'save_workbench']) {
    const result = await call(client, tool, { workbench: invalid });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /创建排查单.*required property 'repo'/);
  }
  assert.deepEqual(writes, []);

  const page = await (await fetch(url)).text();
  const target = rowAction(page, url, '42');
  const response = await postAction(target, url);
  assert.equal(response.status, 200, await response.text());
  assert.equal(writes[0].repo, 'incident-log');
});

test('only a same-origin POST can write, and a row that has disappeared cannot be submitted', async t => {
  const { client, url, writes, setBuilds } = await startBuildWorkbench(t);
  const { structuredContent: saved } = await call(client, 'save_workbench', { workbench });
  const target = rowAction(await (await fetch(saved.url)).text(), saved.url, '42');

  const get = await fetch(target);
  assert.equal(get.status, 405);
  const missingOrigin = await fetch(target, { method: 'POST' });
  assert.equal(missingOrigin.status, 403);
  const wrongOrigin = url.replace('127.0.0.1', 'localhost');
  const crossOrigin = await fetch(target, { method: 'POST', headers: { Origin: wrongOrigin } });
  assert.equal(crossOrigin.status, 403);

  setBuilds([{ id: 43, url: 'https://builds.example/runs/43' }]);
  const stale = await postAction(target, saved.url);
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /这条记录已经不在当前工作台/);
  assert.deepEqual(writes, []);
});

test('the first matching feedback rule shows its message and its issue link', async t => {
  const { client, writes } = await startBuildWorkbench(t, { createIssue: () => ({
    content: [],
    structuredContent: {
      created: true,
      issue: { url: 'https://github.com/support/incident-log/issues/7' },
      url: 'https://github.com/support/incident-log/issues/8',
    },
  }) });
  const definition = {
    ...feedbackWorkbench,
    actions: [{
      ...feedbackWorkbench.actions[0],
      feedback: [
        { when: { path: '/created', equals: true }, message: '已创建排查单', resultUrlPath: '/issue/url' },
        { when: { path: '/created', equals: true }, message: '后续反馈', resultUrlPath: '/url' },
      ],
    }],
  };
  const preview = await call(client, 'preview_workbench_draft', { workbench: definition });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  const saved = await call(client, 'save_workbench', { workbench: definition });
  assert.ok(saved.structuredContent?.url, saved.content[0].text);
  const { url } = saved.structuredContent;
  const target = rowAction(await (await fetch(url)).text(), url, '42');
  assert.deepEqual(writes, []);

  const response = await postAction(target, url);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /已创建排查单/);
  assert.match(html, /href="https:\/\/github\.com\/support\/incident-log\/issues\/7"[^>]*>查看结果/);
  assert.doesNotMatch(html, /后续反馈|issues\/8/);
});

test('feedback rules decide the page even when an unmatched reply includes a link and a generic success flag', async t => {
  const { client } = await startBuildWorkbench(t, { createIssue: () => ({
    content: [],
    structuredContent: { success: true, url: 'https://github.com/support/incident-log/issues/7' },
  }) });
  const definition = {
    ...feedbackWorkbench,
    actions: [{
      ...feedbackWorkbench.actions[0],
      feedback: [{ ...feedbackWorkbench.actions[0].feedback[0], resultUrlPath: '/url' }],
    }],
  };
  const { structuredContent: saved } = await call(client, 'save_workbench', { workbench: definition });
  const target = rowAction(await (await fetch(saved.url)).text(), saved.url, '42');
  const response = await postAction(target, saved.url);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /已收到工具返回，尚未确认业务结果/);
  assert.match(html, /href="\/workbenches\/failed-builds">返回失败构建/);
  assert.doesNotMatch(html, /操作成功|操作结果不确定|查看结果/);
});

test('matched feedback shows only its message when it has no usable link', async t => {
  let issue;
  const { client } = await startBuildWorkbench(t, { createIssue: () => ({
    content: [],
    structuredContent: { created: true, issue, url: 'https://github.com/support/incident-log/issues/7' },
  }) });
  const rule = feedbackWorkbench.actions[0].feedback[0];
  for (const [resultUrlPath, issueResult] of [
    [undefined, {}],
    ['/issue/url', {}],
    ['/issue/url', { url: 'javascript:alert(1)' }],
  ]) {
    issue = issueResult;
    const definition = {
      ...feedbackWorkbench,
      actions: [{
        ...feedbackWorkbench.actions[0],
        feedback: [
          { ...rule, resultUrlPath },
          { ...rule, message: '后续反馈', resultUrlPath: '/url' },
        ],
      }],
    };
    const { structuredContent: saved } = await call(client, 'save_workbench', { workbench: definition });
    const target = rowAction(await (await fetch(saved.url)).text(), saved.url, '42');
    const response = await postAction(target, saved.url);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /已创建排查单/);
    assert.doesNotMatch(html, /后续反馈|操作成功|查看结果|issues\/7|javascript:/);
  }
});

test('an empty tool reply is unconfirmed while an explicit JSON null can match a rule', async t => {
  let reply = { content: [] };
  const { client } = await startBuildWorkbench(t, { createIssue: () => reply });
  const nullWorkbench = {
    ...feedbackWorkbench,
    actions: [{
      ...feedbackWorkbench.actions[0],
      feedback: [{ when: { path: '', equals: null }, message: '返回了 <null>' }],
    }],
  };
  const { structuredContent: saved } = await call(client, 'save_workbench', { workbench: nullWorkbench });
  const target = rowAction(await (await fetch(saved.url)).text(), saved.url, '42');

  const empty = await postAction(target, saved.url);
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /已收到工具返回，尚未确认业务结果/);

  reply = { content: [{ type: 'text', text: 'null' }] };
  const explicitNull = await postAction(target, saved.url);
  assert.equal(explicitNull.status, 200);
  assert.match(await explicitNull.text(), /<p>返回了 &lt;null&gt;<\/p>/);
});

test('losing the reply after dispatch asks the user to verify before repeating the write', async t => {
  const { client, writes } = await startBuildWorkbench(t, { createIssue: disconnect => {
    disconnect();
    return { content: [] };
  } });
  const { structuredContent: saved } = await call(client, 'save_workbench', { workbench: feedbackWorkbench });
  const target = rowAction(await (await fetch(saved.url)).text(), saved.url, '42');
  const response = await postAction(target, saved.url);
  assert.equal(response.status, 502);
  const html = await response.text();
  const { document } = new JSDOM(html, { url: saved.url }).window;
  assert.match(document.querySelector('[role=alert]')?.textContent ?? '', /未收到工具回执.*操作结果不确定.*到源系统核对.*再决定是否重试/);
  assert.equal([...document.links].find(link => link.textContent === '返回失败构建')?.href, saved.url);
  assert.equal(writes.length, 1);
});

for (const { name, result, message, outputSchema, rpcError, definition = workbench } of [
  {
    name: 'a JSON-RPC rejection displays the source reason',
    definition: feedbackWorkbench,
    rpcError: Object.assign(new Error('The repository does not accept this issue type'), { code: ErrorCode.InvalidParams }),
    message: /操作失败.*The repository does not accept this issue type/,
  },
  {
    name: 'a server-defined JSON-RPC error displays the source reason',
    definition: feedbackWorkbench,
    rpcError: Object.assign(new Error('Repository is archived'), { code: -32000 }),
    message: /操作失败.*Repository is archived/,
  },
  {
    name: 'an explicit write failure with structured error details displays the source reason',
    definition: feedbackWorkbench,
    outputSchema: { id: z.number(), url: z.string() },
    result: {
      isError: true,
      content: [{ type: 'text', text: 'Repository permission denied' }],
      structuredContent: { created: true },
    },
    message: /操作失败.*请到源系统核对后再试.*Repository permission denied/,
  },
  {
    name: 'a write response without a usable result link asks the user to check the source',
    result: { content: [{ type: 'text', text: '{"id":7,"url":"javascript:alert(1)"}' }] },
    message: /操作结果不确定.*到源系统核对/,
  },
]) {
  test(name, async t => {
    const { client, writes } = await startBuildWorkbench(t, { createIssue: () => result, outputSchema, rpcError });
    const { structuredContent: saved } = await call(client, 'save_workbench', { workbench: definition });
    const target = rowAction(await (await fetch(saved.url)).text(), saved.url, '42');
    const response = await postAction(target, saved.url);
    assert.equal(response.status, 502);
    const html = await response.text();
    assert.match(html, message);
    assert.match(html, /href="\/workbenches\/failed-builds">返回失败构建/);
    assert.doesNotMatch(html, /javascript:|查看结果|已创建排查单/);
    assert.equal(writes.length, 1);
  });
}
