import assert from 'node:assert/strict';
import test from 'node:test';
import { call, copySelection, startRunner, startSource } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const records = [
  { id: 42, branch: 'main', status: '成功', log: '构建完成' },
  { id: 43, branch: 'release', status: '失败', log: '开头  缺少 <文件>\n请重试  结尾' },
];

async function openBuilds(t) {
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(records) }],
    }));
  });
  const { client } = await startRunner(t, { sources: { ci: { url } } });
  const fields = [{ label: '分支', path: '/branch' }, { label: '结果', path: '/status' }];
  const workbench = {
    id: 'builds', title: '发布排查', query: { source: 'ci', tool: 'list_builds' }, rowKey: '/id',
    preset: { type: 'split', children: [
      { type: 'list', label: '最近构建', fields },
      { type: 'tabs', tabs: [
        { label: '构建', content: { type: 'detail', label: '详情', fields } },
        { label: '日志', content: { type: 'text', label: '构建日志', path: '/log' } },
      ] },
    ] },
  };
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { document } = await openWorkbenchPage(t, saved.structuredContent.url);
  const find = selector => document.querySelector(selector);
  const share = () => copySelection(t, document, client);
  const builds = document.querySelectorAll('.bench-list button');
  const tabs = document.querySelectorAll('[role=tab]');
  return { document, find, share, builds, tabs };
}

test('pointing at a preset row keeps the selected build and shares the pointed record through MCP', async t => {
  const { find, share, builds } = await openBuilds(t);
  builds[0].click();
  find('#annotate-element').click();
  builds[1].querySelector('strong').click();
  assert.equal(find('dd').textContent, 'main');
  assert.match(find('#selection').value, /最近构建.*release/s);
  const { read } = await share();
  const { structuredContent } = await read();
  assert.deepEqual(structuredContent, {
    workbench: 'builds', type: 'component', component: 'list', label: '最近构建',
    filters: {}, source: 'ci', rowKey: '43', record: records[1], value: 'release\n失败',
  });
});

test('a freshly rendered detail keeps its visible fields and record when the user moves on', async t => {
  const { find, share, builds } = await openBuilds(t);
  builds[0].click();
  builds[1].click();
  find('#annotate-element').click();
  find('dd').click();
  find('#cancel-annotation').click();
  builds[0].click();
  const { read } = await share();
  const { structuredContent } = await read();
  assert.equal(structuredContent.component, 'detail');
  assert.equal(structuredContent.rowKey, '43');
  assert.equal(structuredContent.value, '分支\nrelease\n结果\n失败');
});

test('annotation stops keyboard tab changes, excludes hidden panels and restores tab navigation on Escape', async t => {
  const { document, find, share, builds, tabs: [summary, log] } = await openBuilds(t);
  builds[1].click();
  const press = key => summary.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true,
  }));
  find('#annotate-element').click();
  summary.focus();
  press('ArrowRight');
  press('Enter');
  const { read } = await share();
  const { structuredContent } = await read();
  assert.equal(summary.getAttribute('aria-selected'), 'true');
  assert.match(structuredContent.value, /release/);
  assert.doesNotMatch(structuredContent.value, /缺少/);
  press('Escape');
  summary.focus();
  press('ArrowRight');
  await t.waitFor(() => assert.equal(log.getAttribute('aria-selected'), 'true'));
});

test('a preset excerpt can be copied without a note and retains the original text after switching rows', async t => {
  const { document, find, share, builds, tabs } = await openBuilds(t);
  builds[1].click();
  tabs[1].click();
  const node = find('.bench-text').firstChild;
  document.getSelection().setBaseAndExtent(node, 2, node, node.length - 2);
  find('#annotate-quote').click();
  const text = '  缺少 <文件>\n请重试  ';
  assert.ok(find('#selection').value.includes(text));
  builds[0].click();
  const { clipboard, read } = await share();
  assert.doesNotMatch(clipboard, /缺少/);
  assert.deepEqual((await read()).structuredContent, {
    workbench: 'builds', type: 'quote', title: '构建日志', text,
  });
});
