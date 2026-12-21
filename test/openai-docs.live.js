import assert from 'node:assert/strict';
import test from 'node:test';
import { call, copySelection, startRunner } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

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

async function docsGuide(t, section) {
  const { client } = await startRunner(t, {
    sources: { [source]: { url: 'https://developers.openai.com/mcp' } },
  });
  async function callSuccessfully(name, inputs) {
    const result = await call(client, name, inputs);
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent;
  }
  const workbench = (await callSuccessfully('get_workbench_design', { section }))[section];
  const draft = await callSuccessfully('preview_workbench_draft', { workbench });
  assert.deepEqual(draft.rows, []);
  const saved = await callSuccessfully('save_workbench', { workbench });
  return { client, callSuccessfully, workbench, saved };
}

test('live Docs preset quotes a selected chapter with the submitted query after a layout change', { timeout: 180_000 }, async t => {
  const { client, callSuccessfully, workbench, saved } = await docsGuide(t, 'searchPreset');
  const { document } = await openWorkbenchPage(t, saved.url);
  const find = selector => document.querySelector('#preset ' + selector);
  const input = find('input[type=search]');
  input.value = args.query;
  find('button').click();
  await t.waitFor(() => assert.ok(find('.bench-list button')), { timeout: 30_000 });
  find('.bench-list button').click();
  await t.waitFor(() => assert.ok(find('.bench-text').textContent), { timeout: 30_000 });

  const { workbench: edited } = await callSuccessfully('get_workbench', { id: workbench.id });
  edited.preset.children[1].type = 'stack';
  await callSuccessfully('preview_workbench_draft', { workbench: edited });
  await callSuccessfully('save_workbench', { workbench: edited });
  const reopened = await callSuccessfully('open_workbench', { id: edited.id });
  assert.equal(reopened.url, saved.url);

  const fresh = (await openWorkbenchPage(t, reopened.url)).document;
  const query = 'Structured Outputs';
  const field = fresh.querySelector('input[type=search]');
  assert.equal(field.value, '');
  field.value = query;
  fresh.querySelector('#preset button').click();
  const { value } = await callSuccessfully('preview_source_tool', { source, tool, args: { query, limit: 5 } });
  const hit = value.hits.find(item => item.anchor) ?? value.hits[0];
  const { url, anchor, hierarchy } = hit;
  await t.waitFor(() => assert.ok(fresh.querySelector('.bench-list button')), { timeout: 30_000 });
  const item = [...fresh.querySelectorAll('.bench-list button')].find(item => item.textContent.includes(url));
  assert.ok(item, 'Expected a result for ' + url);
  item.click();
  const expected = await callSuccessfully('preview_source_tool', {
    source, tool: 'fetch_openai_doc', args: { url, anchor: anchor || '' },
  });
  const detail = fresh.querySelector('.bench-text');
  await t.waitFor(() => assert.ok(detail.textContent), { timeout: 30_000 });
  assert.equal(detail.textContent, expected.value);
  assert.equal(fresh.querySelector('dd a').href, url);
  field.value = 'Unsubmitted edit';
  const text = expected.value.slice(0, 120);
  fresh.getSelection().setBaseAndExtent(detail.firstChild, 0, detail.firstChild, text.length);
  fresh.querySelector('#annotate-quote').click();
  const { read } = await copySelection(t, fresh, client);
  assert.deepEqual((await read()).structuredContent, {
    workbench: workbench.id, type: 'quote', text, title: hierarchy.lvl1, url, query,
  });
});

test('live Docs search, reading, quoting and reopening work through the custom example', { timeout: 180_000 }, async t => {
  const { client, callSuccessfully, workbench, saved } = await docsGuide(t, 'searchExample');
  const { custom, document } = await openWorkbenchPage(t, saved.url);
  const find = selector => custom.querySelector(selector);
  await t.waitFor(() => assert.ok(find('input')));
  let previous;
  for (const query of [args.query, 'Structured Outputs']) {
    find('input').value = query;
    find('#search').click();
    const search = await callSuccessfully('preview_source_tool', { source, tool, args: { query, limit: 5 } });
    const hits = search.value.hits.filter(hit => hit.url !== previous);
    const hit = hits.find(hit => hit.anchor) ?? hits[0];
    assert.ok(hit, 'Expected a different document for ' + query);
    const { url, hierarchy, anchor } = hit;
    await t.waitFor(() => assert.ok(find('#results button')), { timeout: 30_000 });
    const item = [...custom.querySelectorAll('#results button')].find(button => button.querySelector('small').textContent === url);
    assert.ok(item, 'Expected a result for ' + url);
    item.click();
    const expected = await callSuccessfully('preview_source_tool', {
      source, tool: 'fetch_openai_doc', args: { url, anchor: anchor || '' },
    });
    const detail = find('#detail');
    await t.waitFor(() => assert.ok(detail.textContent), { timeout: 30_000 });
    assert.equal(find('#url').textContent, url);
    assert.ok(find('#title').textContent.includes(hierarchy.lvl1));
    assert.equal(detail.textContent, expected.value);
    previous = url;
  }

  const node = find('#detail').firstChild;
  const text = node.data.slice(0, 120);
  custom.getSelection().setBaseAndExtent(node, 0, node, text.length);
  find('#quote').click();
  await t.waitFor(() => assert.ok(document.querySelector('#selection').value.includes(previous)));
  const { read } = await copySelection(t, document, client);
  assert.deepEqual((await read()).structuredContent, {
    workbench: workbench.id, type: 'quote', text,
    title: find('#title').textContent, url: previous, query: 'Structured Outputs',
  });

  const reopened = await callSuccessfully('open_workbench', { id: workbench.id });
  assert.equal(reopened.url, saved.url);
  const fresh = (await openWorkbenchPage(t, reopened.url)).custom;
  await t.waitFor(() => assert.equal(fresh.querySelector('input')?.value, ''));
  assert.equal(fresh.querySelector('#results button'), null);
  fresh.querySelector('input').value = args.query;
  fresh.querySelector('#search').click();
  await t.waitFor(() => assert.ok(fresh.querySelector('#results button')), { timeout: 30_000 });
});
