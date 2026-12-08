import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { call, startRunner, startSource, stop } from './helpers.js';

const runs = {
  'octo/portal': [
    { id: 41, head_branch: 'main', conclusion: 'failure', html_url: 'https://github.com/octo/portal/actions/runs/41' },
    { id: 42, head_branch: 'release', conclusion: 'success', html_url: 'https://github.com/octo/portal/actions/runs/42' },
  ],
  'octo/worker': [
    { id: 41, head_branch: 'release', conclusion: 'failure', html_url: 'https://github.com/octo/worker/actions/runs/41' },
    { id: 43, head_branch: 'main', conclusion: 'failure', html_url: 'https://github.com/octo/worker/actions/runs/43' },
  ],
};

const workbench = {
  id: 'release-triage',
  title: '发布排查台',
  queries: ['octo/portal', 'octo/worker'].map(repository => ({
    source: 'ci',
    tool: 'list_builds',
    args: { repository },
    resultPath: '/builds',
    rowFields: { repository },
    where: { path: '/conclusion', equals: 'failure' },
  })),
  rowKey: '/html_url',
  columns: [
    { label: '仓库', path: '/repository' },
    { label: '分支', path: '/head_branch' },
    { label: '原构建', path: '/html_url', type: 'link' },
  ],
};

async function releaseSources(t, currentRuns = runs, writes = []) {
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', {
      inputSchema: { repository: z.string() },
      annotations: { readOnlyHint: true },
    }, ({ repository }) => ({
      structuredContent: { builds: currentRuns[repository] },
      content: [{ type: 'text', text: 'Workflow runs' }],
    }));
    mcp.registerTool('issue_write', {
      inputSchema: { method: z.literal('create'), owner: z.string(), repo: z.string(), title: z.string(), body: z.string() },
    }, args => {
      writes.push(args);
      return {
        structuredContent: { url: `https://github.com/octo/incident-log/issues/${writes.length}` },
        content: [{ type: 'text', text: 'Issue created' }],
      };
    });
  });
  return { ci: { url, write: ['issue_write'] } };
}

test('a draft aggregates failed runs from each repository into one table', async t => {
  const { client } = await startRunner(t, { sources: await releaseSources(t) });
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  assert.deepEqual(preview.structuredContent.rows.map(row => row.cells), [
    ['octo/portal', 'main', 'https://github.com/octo/portal/actions/runs/41'],
    ['octo/worker', 'release', 'https://github.com/octo/worker/actions/runs/41'],
    ['octo/worker', 'main', 'https://github.com/octo/worker/actions/runs/43'],
  ]);
});

const filteredWorkbench = {
  ...workbench,
  filters: [
    { id: 'repository', label: '仓库', path: '/repository' },
    { id: 'branch', label: '分支', path: '/head_branch' },
  ],
};

test('the saved page filters the build table by repository and branch', async t => {
  const { client } = await startRunner(t, { sources: await releaseSources(t) });
  const result = await call(client, 'save_workbench', { workbench: filteredWorkbench });
  assert.ok(result.structuredContent?.url, result.content[0].text);
  const { url } = result.structuredContent;

  const initial = await (await fetch(url)).text();
  assert.match(initial, /<select name="repository">.*?value="octo\/portal".*?value="octo\/worker"/s);
  assert.match(initial, /<select name="branch">.*?value="main".*?value="release"/s);

  const byRepository = await (await fetch(`${url}?repository=octo%2Fworker`)).text();
  assert.match(byRepository, /octo\/worker\/actions\/runs\/41/);
  assert.doesNotMatch(byRepository, /octo\/portal\/actions\/runs\/41/);

  const byBranch = await (await fetch(`${url}?branch=main`)).text();
  assert.match(byBranch, /octo\/portal\/actions\/runs\/41/);
  assert.match(byBranch, /octo\/worker\/actions\/runs\/43/);
  assert.doesNotMatch(byBranch, /octo\/worker\/actions\/runs\/41/);

  const both = await (await fetch(`${url}?repository=octo%2Fworker&branch=main`)).text();
  assert.match(both, /value="octo\/worker" selected/);
  assert.match(both, /value="main" selected/);
  assert.match(both, /octo\/worker\/actions\/runs\/43/);
  assert.doesNotMatch(both, /actions\/runs\/41/);
});

test('a filtered row writes its own build link before and after restarting at the same address', async t => {
  const currentRuns = structuredClone(runs);
  const writes = [];
  const sources = await releaseSources(t, currentRuns, writes);
  const first = await startRunner(t, { sources });
  const result = await call(first.client, 'save_workbench', { workbench: {
    ...filteredWorkbench,
    actions: [{
      id: 'create-issue', label: '创建排查单', source: 'ci', tool: 'issue_write',
      args: { method: 'create', owner: 'octo', repo: 'incident-log', title: '跟进失败构建' },
      rowArgs: { body: '/html_url' }, resultUrlPath: '/url',
    }],
  } });
  assert.ok(result.structuredContent?.url, result.content[0].text);
  const { url } = result.structuredContent;
  await first.client.close();
  assert.deepEqual(writes, []);

  const worker = await (await fetch(`${url}?repository=octo%2Fworker&branch=release`)).text();
  assert.match(worker, /octo\/worker\/actions\/runs\/41/);
  const firstIssue = await submitOnlyVisibleAction(worker, url);
  assert.match(firstIssue, /href="https:\/\/github\.com\/octo\/incident-log\/issues\/1"/);

  const port = first.server.address().port;
  await stop(first.server);
  currentRuns['octo/portal'] = [
    { id: 44, head_branch: 'hotfix/2', conclusion: 'failure', html_url: 'https://github.com/octo/portal/actions/runs/44' },
  ];
  const second = await startRunner(t, { sources, dataDir: first.dataDir, port });
  await second.client.close();

  const current = await (await fetch(url)).text();
  assert.match(current, /octo\/portal\/actions\/runs\/44/);
  assert.doesNotMatch(current, /octo\/portal\/actions\/runs\/41/);
  const portal = await (await fetch(`${url}?repository=octo%2Fportal&branch=hotfix%2F2`)).text();
  const secondIssue = await submitOnlyVisibleAction(portal, url);
  assert.match(secondIssue, /href="https:\/\/github\.com\/octo\/incident-log\/issues\/2"/);
  assert.deepEqual(writes, [
    { method: 'create', owner: 'octo', repo: 'incident-log', title: '跟进失败构建', body: 'https://github.com/octo/worker/actions/runs/41' },
    { method: 'create', owner: 'octo', repo: 'incident-log', title: '跟进失败构建', body: 'https://github.com/octo/portal/actions/runs/44' },
  ]);
});

async function submitOnlyVisibleAction(page, url) {
  const forms = [...page.matchAll(/<form method="post" action="([^"]+)"><button type="submit">创建排查单<\/button>/g)];
  assert.equal(forms.length, 1);
  const action = await fetch(new URL(forms[0][1], url), { method: 'POST', headers: { Origin: new URL(url).origin } });
  const content = await action.text();
  assert.equal(action.status, 200, content);
  return content;
}
