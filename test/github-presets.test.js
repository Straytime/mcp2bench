import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { assertInvalidWorkbench, call, copySelection, startRunner, startSource } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const target = { owner: 'octo', repo: 'test' };
const issueUrl = 'https://github.com/octo/test/issues/42';
const title = '列表显示异常';
const body = '第二行\n存在 <标签>';
const comment = '复现步骤见正文';
const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

function build(id, head_branch, conclusion = 'failure') {
  return {
    id, head_branch, conclusion, display_title: '构建 ' + id, event: 'push', run_number: id + 100,
    html_url: 'https://github.com/openai/codex/actions/runs/' + id,
  };
}

async function github(t, preset, {
  rejectComment = false, rejectRead = false, lost, layout, receipt = { id: '17590', url: issueUrl },
} = {}) {
  const requests = [];
  const repo = { owner: z.string(), repo: z.string() };
  const issue = { ...repo, issue_number: z.number().int() };
  let comments = 0;
  let savedBody;
  const url = await startSource(t, (mcp, dropReply) => {
    mcp.registerTool('actions_list', {
      annotations: { readOnlyHint: true },
      inputSchema: {
        ...repo, method: z.literal('list_workflow_runs'), resource_id: z.string(),
        workflow_runs_filter: z.object({ status: z.literal('completed') }), perPage: z.number(),
      },
    }, () => reply({ workflow_runs: [build(1, 'main'), build(2, 'main', 'success'), build(3, 'feature')] }));
    mcp.registerTool('issue_write', {
      inputSchema: { ...repo, method: z.literal('create'), title: z.string(), body: z.string() },
    }, args => {
      savedBody = args.body;
      if (lost === 'create') dropReply();
      return reply(receipt);
    });
    mcp.registerTool('add_issue_comment', {
      inputSchema: { ...issue, body: z.string() },
    }, () => {
      if (rejectComment) {
        rejectComment = false;
        return { isError: true, content: [{ type: 'text', text: '评论被拒绝' }] };
      }
      if (lost === 'comment') dropReply();
      comments++;
      return reply({ id: '991', url: issueUrl + '#issuecomment-991' });
    });
    mcp.registerTool('issue_read', {
      annotations: { readOnlyHint: true }, inputSchema: { ...issue, method: z.literal('get') },
    }, () => {
      if (rejectRead) {
        rejectRead = false;
        return { isError: true, content: [{ type: 'text', text: '无读取权限' }] };
      }
      return reply({ number: 42, title: '远端标题', body: savedBody, comments, html_url: issueUrl });
    });
  }, {
    rejectCall(message) {
      if (message.method === 'tools/call') requests.push(message.params);
    },
  });
  const { client } = await startRunner(t, { sources: { github: { url, write: ['issue_write', 'add_issue_comment'] } } });
  const example = (await call(client, 'get_workbench_design')).structuredContent[preset];
  assert.ok(example, 'The guide should include ' + preset);
  if (layout) example.preset.type = layout;
  const workbench = JSON.parse(JSON.stringify(example).replaceAll('YOUR-OWNER', target.owner).replaceAll('YOUR-REPO', target.repo));
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const reopened = await call(client, 'open_workbench', { id: workbench.id });
  assert.equal(reopened.structuredContent.url, saved.structuredContent.url);
  const { document } = await openWorkbenchPage(t, reopened.structuredContent.url);
  const find = selector => document.querySelector('#preset ' + selector);
  const field = name => find('[name=' + name + ']');
  function fill(name, value) {
    field(name).value = value;
    field(name).dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
  }
  const button = label => Array.from(document.querySelectorAll('#preset button')).find(b => b.textContent === label);
  const dialog = document.querySelector('dialog');
  function review(label, confirm = true) {
    button(label).click();
    assert.ok(dialog.open);
    const content = dialog.textContent;
    dialog.querySelector(confirm ? '[type=submit]' : '[type=button]').click();
    return content;
  }
  return { client, workbench, document, requests, find, field, fill, button, review };
}

test('a blank form previews each edit locally without needing a selected record or a tool call', async t => {
  const { find, field, fill, requests } = await github(t, 'issuePreset');
  assert.equal(field('title').required, true);
  assert.ok(find('textarea[name=body]'));
  fill('title', '临时标题');
  fill('title', title);
  fill('body', body);
  fill('comment', comment);
  const preview = find('[data-component=stack]');
  for (const value of [title, body, comment]) assert.ok(preview.textContent.includes(value));
  assert.doesNotMatch(preview.textContent, /临时标题/);
  assert.deepEqual(requests, []);
});

const create = '核对并创建 Issue';

test('create reviews the exact draft, retains a cancelled draft and links the returned number only after confirmation', async t => {
  const { field, fill, requests, button, review, find } = await github(t, 'issuePreset');
  assert.ok(button(create)?.disabled);
  fill('title', title);
  fill('body', body);
  fill('comment', comment);
  const content = review(create, false);
  assert.match(content, /github .*issue_write.*octo.*test.*create.*列表显示异常/s);
  assert.ok(!content.includes(comment));
  await t.waitFor(() => assert.match(find('[data-component=button]').textContent, /已取消/));
  assert.deepEqual(requests, []);
  assert.equal(field('body').value, body);
  fill('title', '新标题');
  review(create);
  await t.waitFor(() => assert.equal(find('a').href, issueUrl));
  assert.deepEqual(requests, [{ name: 'issue_write', arguments: { ...target, title: '新标题', body, method: 'create' } }]);
  assert.ok(button(create).disabled);
  assert.ok(field('title').readOnly);
  assert.equal(field('comment').value, comment);
  assert.equal(field('comment').readOnly, false);
});

const addComment = '核对并添加评论';
const read = '读取 Issue 详情';

test('Markdown preview formats edits locally and submits only the reviewed source, which can be read back', async t => {
  const { field, fill, requests, find, button, review } = await github(t, 'markdownPreset');
  const preview = find('iframe').contentDocument;
  fill('title', title);
  fill('body', '## 草稿');
  await t.waitFor(() => assert.equal(preview.querySelector('h2').textContent, '草稿'));
  const source = '## 步骤\n\n- **打开** `首页`\n- <button>重试</button>\n';
  fill('body', source);
  await t.waitFor(() => assert.equal(preview.querySelector('li strong').textContent, '打开'));
  assert.equal(preview.querySelector('code').textContent, '首页');
  assert.equal(preview.querySelector('button'), null);
  assert.equal(field('body').value, source);
  assert.deepEqual(requests, []);
  assert.ok(review(create).includes(JSON.stringify(source)));
  await t.waitFor(() => assert.equal(find('a').href, issueUrl));
  assert.deepEqual(requests, [{ name: 'issue_write', arguments: { ...target, title, body: source, method: 'create' } }]);
  button(read).click();
  await t.waitFor(() => assert.ok(find('dl').textContent.includes(source)));
});

test('comment and read are independent actions, retrying either keeps the completed steps', async t => {
  const { field, fill, requests, button, review, find } = await github(t, 'issuePreset', { rejectComment: true, rejectRead: true });
  fill('title', title);
  fill('comment', comment);
  assert.ok(button(addComment)?.disabled);
  assert.ok(button(read)?.disabled);
  review(create);
  await t.waitFor(() => assert.equal(find('a').href, issueUrl));
  const content = review(addComment, false);
  assert.match(content, /add_issue_comment.*issue_number42.*复现步骤见正文/s);
  await t.waitFor(() => assert.ok(!button(addComment).disabled));
  assert.deepEqual(requests.map(r => r.name), ['issue_write']);
  review(addComment);
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /调用失败.*评论被拒绝/));
  assert.equal(find('a').href, issueUrl);
  assert.equal(field('comment').value, comment);
  assert.equal(field('comment').readOnly, false);
  assert.ok(button(create).disabled);
  fill('comment', '补充说明');
  review(addComment);
  await t.waitFor(() => assert.match(find('[data-component=stack]').textContent, /收到评论回执/));
  assert.equal(requests[2].arguments.body, '补充说明');
  button(read).click();
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /无读取权限/));
  assert.ok(button(create).disabled);
  assert.ok(button(addComment).disabled);
  button(read).click();
  await t.waitFor(() => assert.match(find('dl').textContent, /远端标题.*评论数1/s));
  assert.deepEqual(requests.map(r => r.name), ['issue_write', 'add_issue_comment', 'add_issue_comment', 'issue_read', 'issue_read']);
  for (const request of requests.slice(1)) assert.equal(request.arguments.issue_number, 42);
});

test('a lost create reply or a global ID without an issue number keeps the draft and stops further writes', async t => {
  for (const [options, message] of [
    [{ lost: 'create' }, /未收到工具回执.*核对/],
    [{ receipt: { id: 77, url: 'https://example.com/events/77' } }, /编号.*核对/],
  ]) {
    const { field, fill, button, review, find, requests } = await github(t, 'issuePreset', options);
    fill('title', title);
    fill('comment', comment);
    review(create);
    await t.waitFor(() => assert.match(find('[role=alert]').textContent, message));
    assert.equal(field('title').value, title);
    assert.ok(button(create).disabled);
    assert.ok(button(addComment).disabled);
    assert.ok(button(read).disabled);
    assert.deepEqual(requests.map(r => r.name), ['issue_write']);
  }
});

test('a lost comment reply in a stacked form preserves the issue and permits a manual read without resending', async t => {
  const { field, fill, requests, button, review, find } = await github(t, 'issuePreset', { layout: 'stack', lost: 'comment', receipt: { number: 42 } });
  fill('title', title);
  review(create);
  await t.waitFor(() => assert.equal(find('a').href, issueUrl));
  assert.ok(button(addComment).disabled);
  fill('comment', comment);
  review(addComment);
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /未收到工具回执.*核对/));
  assert.equal(find('a').href, issueUrl);
  assert.equal(field('comment').value, comment);
  assert.ok(button(create).disabled);
  assert.ok(button(addComment).disabled);
  button(read).click();
  await t.waitFor(() => assert.match(find('dl').textContent, /远端标题.*评论数1/s));
  assert.deepEqual(requests.map(r => r.name), ['issue_write', 'add_issue_comment', 'issue_read']);
});

test('a filtered failed build targets a different repository and its receipt retains the submitted source', async t => {
  const { client, document, requests, find, button, review } = await github(t, 'buildPreset');
  assert.deepEqual(requests.at(-1), { name: 'actions_list', arguments: {
    owner: 'openai', repo: 'codex', method: 'list_workflow_runs', resource_id: 'blocking-ci.yml',
    workflow_runs_filter: { status: 'completed' }, perPage: 30,
  } });
  assert.ok(button(create).disabled);
  const choices = find('.bench-list');
  assert.doesNotMatch(choices.textContent, /构建 2/);
  const branch = document.querySelector('.filters [name=branch]');
  function filter(value) {
    branch.value = value;
    branch.dispatchEvent(new document.defaultView.Event('change'));
  }
  filter('feature');
  choices.querySelector('button:only-child').click();
  const source = 'https://github.com/openai/codex/actions/runs/3';
  assert.match(find('dl').textContent, /构建 3.*failure/s);
  assert.equal(find('dl a').href, source);
  const content = review(create);
  assert.ok(content.includes(source));
  await t.waitFor(() => assert.equal(find('[data-component=button] a').href, issueUrl));
  assert.deepEqual(requests.filter(r => r.name === 'issue_write'), [{
    name: 'issue_write', arguments: { ...target, title: '构建 3', body: source, method: 'create' },
  }]);
  filter('main');
  choices.querySelector('button:only-child').click();
  assert.match(find('dl').textContent, /构建 1/);
  assert.ok(find('.bench-text').textContent.includes(source));
  assert.equal(find('[data-component=button] a').href, issueUrl);
  assert.ok(button(create).disabled);
  button(read).click();
  await t.waitFor(() => assert.match(find('.bench-split').textContent, /远端标题/));
  assert.equal(requests.at(-1).arguments.issue_number, 42);

  document.querySelector('#annotate-element').click();
  for (const [element, expected] of [
    [find('.bench-text'), source],
    [find('[data-component=detail]:last-child dd'), '远端标题'],
  ]) {
    element.click();
    const { read } = await copySelection(t, document, client);
    const { structuredContent } = await read();
    assert.ok(structuredContent.value.includes(expected));
    assert.equal(structuredContent.rowKey, undefined);
    assert.equal(structuredContent.record, undefined);
  }
});

test('preview and save reject broken preview and receipt references before calling GitHub', async t => {
  const { client, requests, workbench: issuePreset } = await github(t, 'issuePreset');
  for (const [change, problem] of [
    [w => { w.preset.children[1].children[0].bind.input = 'unknown'; }, /unknown/],
    [w => { delete w.calls[0].receipt; }, /create.*receipt/],
    [w => { w.preset.children[1].children.splice(3, 1); }, /create.*trigger/],
    [w => { w.calls[0].inputArgs.title = { result: 'create', path: '/title' }; }, /create.*itself/],
    [w => { w.calls[0].receipt.linkPrefix = 'javascript:alert(1)'; }, /HTTP/],
  ]) {
    const workbench = structuredClone(issuePreset);
    change(workbench);
    await assertInvalidWorkbench(client, workbench, problem);
  }
  assert.deepEqual(requests, []);
});
