import assert from 'node:assert/strict';
import test from 'node:test';
import { call, startRunner } from './helpers.js';

const source = 'openai-docs';
const tool = 'search_openai_docs';
const args = { query: 'MCP Streamable HTTP', limit: 3 };
const workbench = {
  id: 'mcp-docs',
  title: 'MCP 文档查阅',
  query: { source, tool, args, resultPath: '/hits' },
  columns: [
    { label: '文档标题', path: '/hierarchy/lvl1' },
    { label: '所在章节', path: '/hierarchy/lvl2' },
    { label: '原文链接', path: '/url', type: 'link' },
  ],
};

test('live OpenAI Docs searches can be saved as a standalone workbench', { timeout: 60_000 }, async t => {
  const { client } = await startRunner(t, {
    sources: { [source]: { url: 'https://developers.openai.com/mcp' } },
  });
  const listed = (await call(client, 'list_source_tools')).structuredContent.sources[0];
  assert.equal(listed.error, undefined);
  const search = listed.tools.find(({ name }) => name === tool);
  assert.equal(search?.annotations?.readOnlyHint, true);
  assert.equal(search.readable, true);

  const read = await call(client, 'preview_source_tool', { source, tool, args });
  assert.ok(!read.isError, read.content[0].text);
  const { hits } = read.structuredContent.value;
  assert.equal(hits.length, args.limit);

  const draft = await call(client, 'preview_workbench_draft', { workbench });
  assert.ok(!draft.isError, draft.content[0].text);
  assert.deepEqual(draft.structuredContent.rows.map(({ cells }) => cells),
    hits.map(({ hierarchy, url }) => [hierarchy.lvl1, hierarchy.lvl2, url]));

  const saved = await call(client, 'save_workbench', { workbench });
  assert.ok(!saved.isError, saved.content[0].text);
  await client.close();

  const response = await fetch(saved.structuredContent.url);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1>MCP 文档查阅<\/h1>/);
  for (const hit of hits) {
    assert.ok(html.includes(hit.hierarchy.lvl1), `Expected the document title ${hit.hierarchy.lvl1}`);
    assert.ok(html.includes(`href="${hit.url}"`), `Expected a link to ${hit.url}`);
  }
});
