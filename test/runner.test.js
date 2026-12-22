import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import { call, startRunner, startSource, stop } from './helpers.js';

test('a blank runner has no configured sources or saved workbenches', async t => {
  const { client, url } = await startRunner(t);
  assert.deepEqual((await call(client, 'list_source_tools')).structuredContent, { sources: [] });
  assert.deepEqual((await call(client, 'list_workbenches')).structuredContent, { workbenches: [] });
  const home = await fetch(url);
  assert.equal(home.status, 200);
  const { document } = new JSDOM(await home.text()).window;
  assert.match(document.body.textContent, /还没有工作台.*宿主 Agent.*搭建/);
});

test('an authorized source exposes actual parameters and permits only read tools in preview', async t => {
  let deletions = 0;
  const sourceUrl = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { inputSchema: { repo: z.string() }, annotations: { readOnlyHint: true } }, ({ repo }) => {
      const value = { builds: [{ repo, branch: 'main' }] };
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    });
    mcp.registerTool('delete_build', {}, () => {
      deletions++;
      return { content: [{ type: 'text', text: 'deleted' }] };
    });
  }, { token: 'fixture-token' });
  const { client } = await startRunner(t, {
    sources: { ci: { url: sourceUrl, headers: { Authorization: 'Bearer ${TEST_CI_TOKEN}' } } },
    env: { TEST_CI_TOKEN: 'fixture-token' },
  });

  const listed = (await call(client, 'list_source_tools')).structuredContent.sources[0];
  assert.equal(listed.source, 'ci');
  assert.equal(listed.tools.find(tool => tool.name === 'list_builds').inputSchema.properties.repo.type, 'string');
  const preview = await call(client, 'preview_source_tool', { source: 'ci', tool: 'list_builds', args: { repo: 'owner/project' } });
  assert.deepEqual(preview.structuredContent, { value: { builds: [{ repo: 'owner/project', branch: 'main' }] } });

  const blocked = await call(client, 'preview_source_tool', { source: 'ci', tool: 'delete_build' });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /ci.*delete_build.*read/i);
  assert.equal(deletions, 0);
});

const buildWorkbench = {
  id: 'failed-builds',
  title: '失败构建',
  query: {
    source: 'ci',
    tool: 'list_builds',
    args: { repo: 'owner/project' },
    resultPath: '/builds',
    rowFields: { repository: 'owner/project' },
    where: { path: '/conclusion', equals: 'failure' },
  },
  rowKey: '/id',
  columns: [
    { label: '仓库', path: '/repository' },
    { label: '分支', path: '/head_branch' },
    { label: '原构建', path: '/html_url', type: 'link' },
  ],
};

function buildData(branch) {
  return {
    builds: [{
      id: 42, head_branch: branch, conclusion: 'failure',
      html_url: 'https://github.com/owner/project/actions/runs/42',
    }, { id: 43, head_branch: 'main', conclusion: 'success' }],
  };
}

function listBuilds(mcp, data) {
  mcp.registerTool('list_builds', { inputSchema: { repo: z.string() }, annotations: { readOnlyHint: true } }, () => ({
    structuredContent: data(),
    content: [{ type: 'text', text: 'Workflow runs' }],
  }));
}

test('preview projects live data into a table and leaves the workbench list empty', async t => {
  const sourceUrl = await startSource(t, mcp => listBuilds(mcp, () => buildData('release')));
  const { client } = await startRunner(t, { sources: { ci: { url: sourceUrl } } });
  const preview = await call(client, 'preview_workbench_draft', { workbench: buildWorkbench });
  assert.deepEqual(preview.structuredContent, {
    id: 'failed-builds',
    title: '失败构建',
    columns: [
      { label: '仓库', path: '/repository' },
      { label: '分支', path: '/head_branch' },
      { label: '原构建', path: '/html_url', type: 'link' },
    ],
    rows: [{ key: '42', cells: ['owner/project', 'release', 'https://github.com/owner/project/actions/runs/42'] }],
  });
  assert.deepEqual((await call(client, 'list_workbenches')).structuredContent, { workbenches: [] });
});

test('MCP opens a live workbench at its saved web address without an embedded UI or relay tools', async t => {
  let branch = 'release';
  const sourceUrl = await startSource(t, mcp => listBuilds(mcp, () => buildData(branch)));
  const { client } = await startRunner(t, { sources: { ci: { url: sourceUrl } } });
  const { tools } = await client.listTools();
  const open = tools.find(tool => tool.name === 'open_workbench');
  assert.equal(open.annotations.readOnlyHint, true);
  assert.equal(open._meta?.ui, undefined);
  assert.equal(client.getServerCapabilities().resources, undefined);
  for (const name of ['stage_workbench_draft', 'stage_workbench_crop', 'read_workbench_crop']) {
    assert.ok(!tools.some(tool => tool.name === name), name);
  }

  const { id } = buildWorkbench;
  const missing = await call(client, 'open_workbench', { id });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /No saved workbench.*failed-builds/);

  const saved = (await call(client, 'save_workbench', { workbench: buildWorkbench })).structuredContent;
  branch = 'hotfix';
  const opened = await call(client, 'open_workbench', { id });
  assert.ok(opened.content[0].text.includes(`](${saved.url})`));
  assert.equal(opened.structuredContent.url, saved.url);
  const [row] = opened.structuredContent.rows;
  assert.equal(row.key, '42');
  assert.equal(row.cells[1], 'hotfix');
  assert.match(await (await fetch(saved.url)).text(), /hotfix/);
});

test('home shows the workbench ID only for links that share a title', async t => {
  const sourceUrl = await startSource(t, mcp => listBuilds(mcp, () => buildData('release')));
  const { client, url } = await startRunner(t, { sources: { ci: { url: sourceUrl } } });
  const titles = { builds: '构建', staging: '失败构建', release: '失败构建' };
  for (const [id, title] of Object.entries(titles)) {
    await call(client, 'save_workbench', { workbench: { ...buildWorkbench, id, title } });
  }
  const { document } = new JSDOM(await (await fetch(url)).text()).window;
  const label = id => document.querySelector(`a[href="/workbenches/${id}"]`).textContent;
  assert.equal(label('builds'), '构建');
  assert.match(label('staging'), /失败构建.*staging/);
  assert.match(label('release'), /失败构建.*release/);
});

test('a saved table opens directly in a browser and fetches current build data', async t => {
  let branch = 'release';
  const sourceUrl = await startSource(t, mcp => listBuilds(mcp, () => buildData(branch)));
  const { client, url } = await startRunner(t, { sources: { ci: { url: sourceUrl } } });
  const title = '失败构建 <release> & ' + 'long-branch-'.repeat(8);
  const saved = await call(client, 'save_workbench', { workbench: { ...buildWorkbench, title } });
  assert.deepEqual(saved.structuredContent, {
    id: 'failed-builds', title, url: url + '/workbenches/failed-builds',
  });
  await client.close();

  const home = await fetch(url);
  const { document } = new JSDOM(await home.text(), { url }).window;
  assert.equal(document.querySelector('h1').textContent, '我的工作台');
  const link = [...document.links].find(link => link.textContent === title);
  assert.equal(link?.href, saved.structuredContent.url);
  branch = '<release/current>';
  const page = await fetch(link.href);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /owner\/project/);
  assert.match(html, /&lt;release\/current&gt;/);
  assert.match(html, /href="https:\/\/github\.com\/owner\/project\/actions\/runs\/42"/);
  assert.doesNotMatch(html, /<release\/current>/);
});

test('a bad replacement leaves the original workbench live at the same address after restart', async t => {
  let branch = 'before-restart';
  const sourceUrl = await startSource(t, mcp => listBuilds(mcp, () => buildData(branch)));
  const sources = { ci: { url: sourceUrl } };
  const first = await startRunner(t, { sources });
  const saved = (await call(first.client, 'save_workbench', { workbench: buildWorkbench })).structuredContent;
  const invalid = {
    ...buildWorkbench,
    title: '不可用的替换',
    query: { ...buildWorkbench.query, resultPath: '/missing' },
  };

  const replacement = await call(first.client, 'save_workbench', { workbench: invalid });
  assert.equal(replacement.isError, true);
  assert.match(replacement.content[0].text, /array.*missing/);
  const port = first.server.address().port;
  await first.client.close();
  await stop(first.server);

  branch = 'after-restart';
  const second = await startRunner(t, { sources, dataDir: first.dataDir, port });
  const listed = await call(second.client, 'list_workbenches');
  assert.deepEqual(listed.structuredContent, { workbenches: [saved] });
  const page = await fetch(saved.url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /失败构建/);
  assert.match(html, /after-restart/);
  assert.doesNotMatch(html, /before-restart|不可用的替换/);
});

test('connection diagnostics identify missing credentials and authorization failures by source', async t => {
  const sourceUrl = await startSource(t, () => {}, { token: 'expected-token' });
  const { client } = await startRunner(t, {
    sources: {
      missing: { url: sourceUrl, headers: { Authorization: 'Bearer ${TEST_CI_TOKEN}' } },
      denied: { url: sourceUrl, headers: { Authorization: 'Bearer wrong-token' } },
    },
  });
  const listing = await call(client, 'list_source_tools');
  const problems = new Map(listing.structuredContent.sources.map(({ source, error }) => [source, error]));
  assert.match(problems.get('missing'), /missing.*TEST_CI_TOKEN.*Authorization/);
  assert.match(problems.get('denied'), /denied.*401.*Authorization/);
  assert.doesNotMatch(JSON.stringify(listing), /wrong-token|expected-token/);
});
