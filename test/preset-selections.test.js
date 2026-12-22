import assert from 'node:assert/strict';
import test from 'node:test';
import { call, copySelection, startBuilds } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const records = [
  { id: 42, branch: 'main', status: '成功', log: '构建完成' },
  { id: 43, branch: 'release', status: '失败', log: '开头  缺少 <文件>\n请重试  结尾' },
];

async function openBuilds(t) {
  const { client } = await startBuilds(t, records);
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

test('the title bar opens a focused draft on demand and retains it while the user checks another build', async t => {
  const { document, find, builds } = await openBuilds(t);
  assert.equal(find('header a').getAttribute('href'), '/');
  assert.equal(find('header h1').textContent, '发布排查');
  const buttons = [...document.querySelectorAll('header button')];
  assert.deepEqual(buttons.map(button => button.textContent), ['标注', '问 Agent']);
  const ask = buttons[1];
  const question = find('#question');
  assert.equal(question.form.hidden, true);
  builds[0].click();
  assert.equal(question.form.hidden, true);
  ask.click();
  assert.equal(question.form.hidden, false);
  assert.equal(document.activeElement, question);
  question.value = '两次构建有哪些区别？';
  question.dispatchEvent(new document.defaultView.Event('input'));
  ask.click();
  assert.equal(question.form.hidden, true);
  assert.equal(document.activeElement, ask);
  builds[1].click();
  assert.equal(question.form.hidden, true);
  ask.click();
  assert.equal(document.activeElement, question);
  assert.equal(question.value, '两次构建有哪些区别？');
  assert.equal(find('#ask [type=submit]').disabled, false);
});

test('pointing at a preset row keeps the selected build and shares the pointed record through MCP', async t => {
  const { document, find, share, builds } = await openBuilds(t);
  builds[0].click();
  find('#annotate').click();
  assert.equal(find('#ask').hidden, true);
  assert.equal(find('#annotation-hint').closest('[hidden]'), null);
  builds[1].querySelector('strong').click();
  assert.equal(find('dd').textContent, 'main');
  assert.match(find('#selection').value, /最近构建.*release/s);
  assert.equal(find('#ask').hidden, false);
  assert.equal(document.activeElement, find('#question'));
  find('#ask-agent').click();
  builds[1].click();
  assert.equal(find('dd').textContent, 'release');
  assert.equal(find('#ask').hidden, true);
  find('#ask-agent').click();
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
  find('#annotate').click();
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
  find('#annotate').click();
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
  assert.equal(find('#ask').hidden, true);
  assert.equal(find('#annotate-quote').closest('[hidden]'), null);
  find('#annotate-quote').click();
  assert.equal(find('#ask').hidden, false);
  assert.equal(document.activeElement, find('#question'));
  const text = '  缺少 <文件>\n请重试  ';
  assert.ok(find('#selection').value.includes(text));
  builds[0].click();
  const { clipboard, read } = await share();
  assert.doesNotMatch(clipboard, /缺少/);
  assert.deepEqual((await read()).structuredContent, {
    workbench: 'builds', type: 'quote', title: '构建日志', text,
  });
});
