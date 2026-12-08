import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { actionTargets, call, postAction, startRunner, startSource } from './helpers.js';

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

async function startBuildWorkbench(t, { enableWrite = true, createIssue } = {}) {
  let builds = [
    { id: 42, url: 'https://builds.example/runs/42' },
    { id: 43, url: 'https://builds.example/runs/43' },
  ];
  const writes = [];
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(builds) }],
    }));
    mcp.registerTool('create_issue', {
      inputSchema: { owner: z.string(), repo: z.string(), title: z.string(), body: z.string() },
    }, args => {
      writes.push(args);
      return createIssue?.() ?? { content: [{
        type: 'text',
        text: JSON.stringify({ id: 7, url: 'https://github.com/support/incident-log/issues/7' }),
      }] };
    });
  });
  const runner = await startRunner(t, {
    sources: { ci: { url: sourceUrl, ...(enableWrite && { write: ['create_issue'] }) } },
  });
  return { ...runner, writes, setBuilds: rows => { builds = rows; } };
}

function rowAction(page, pageUrl, rowKey) {
  return actionTargets(page, pageUrl).find(target => target.searchParams.get('row') === rowKey);
}

test('drafting and opening a workbench only reads, then the clicked row creates an issue in the configured repository', async t => {
  const { client, writes, setBuilds } = await startBuildWorkbench(t);

  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.deepEqual(preview.structuredContent?.actions, [{ id: 'create-issue', label: '创建排查单' }], preview.content[0].text);
  const { structuredContent: saved } = await call(client, 'save_workbench', { workbench });
  await client.close();
  const page = await fetch(saved.url);
  const html = await page.text();
  assert.match(html, /创建排查单/);
  const target = rowAction(html, saved.url, '43');
  assert.ok(target);
  assert.deepEqual(writes, []);

  setBuilds([
    { id: 43, url: 'https://builds.example/runs/43?updated=1' },
    { id: 42, url: 'https://builds.example/runs/42' },
  ]);
  const clicked = await postAction(target, saved.url);
  assert.equal(clicked.status, 200);
  assert.match(await clicked.text(), /href="https:\/\/github\.com\/support\/incident-log\/issues\/7"/);
  assert.deepEqual(writes, [{
    owner: 'support', repo: 'incident-log', title: '构建失败', body: 'https://builds.example/runs/43?updated=1',
  }]);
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

for (const { name, result, message } of [
  {
    name: 'an explicit write failure displays the source error and asks the user to check before retrying',
    result: { isError: true, content: [{ type: 'text', text: 'Repository permission denied' }] },
    message: /操作失败.*请到源系统核对后再试.*Repository permission denied/,
  },
  {
    name: 'a write response without a usable result link asks the user to check the source',
    result: { content: [{ type: 'text', text: '{"id":7,"url":"javascript:alert(1)"}' }] },
    message: /操作结果不确定.*到源系统核对/,
  },
]) {
  test(name, async t => {
    const { client, writes } = await startBuildWorkbench(t, { createIssue: () => result });
    const { structuredContent: saved } = await call(client, 'save_workbench', { workbench });
    const target = rowAction(await (await fetch(saved.url)).text(), saved.url, '42');
    const response = await postAction(target, saved.url);
    assert.equal(response.status, 502);
    const html = await response.text();
    assert.match(html, message);
    assert.doesNotMatch(html, /javascript:|查看结果/);
    assert.equal(writes.length, 1);
  });
}
