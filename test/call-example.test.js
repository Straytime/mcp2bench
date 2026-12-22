import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { call, startRunner, startSource } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const repository = { owner: 'octo', repo: 'test' };
const issueUrl = 'https://github.com/octo/test/issues/42';
const title = '列表显示异常';
const body = '第二行\n存在 <标签>';
const comment = '复现步骤见正文';
const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

async function openExample(t, {
  rejectComment = false, rejectRead = false, loseReceipt = false, receipt = { id: '17590', url: issueUrl },
} = {}) {
  let comments = 0;
  const requests = [];
  const repo = { owner: z.string(), repo: z.string() };
  const issue = { ...repo, issue_number: z.number().int() };
  const url = await startSource(t, (mcp, dropReply) => {
    mcp.registerTool('issue_write', {
      inputSchema: { ...repo, method: z.literal('create'), title: z.string(), body: z.string() },
    }, () => {
      if (loseReceipt) dropReply();
      return reply(receipt);
    });
    mcp.registerTool('add_issue_comment', {
      inputSchema: { ...issue, body: z.string() },
    }, () => {
      if (rejectComment) {
        rejectComment = false;
        return { isError: true, content: [{ type: 'text', text: '评论被拒绝' }] };
      }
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
      return reply({ number: 42, title: '来自 GitHub 的标题', body, comments, html_url: issueUrl });
    });
  }, {
    rejectCall(message) {
      if (message.method === 'tools/call') requests.push(message.params);
    },
  });
  const { client } = await startRunner(t, { sources: { github: { url, write: ['issue_write', 'add_issue_comment'] } } });
  const { callExample: workbench } = (await call(client, 'get_workbench_design')).structuredContent;
  assert.ok(workbench);
  for (const binding of workbench.calls) Object.assign(binding.args, repository);
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  assert.deepEqual(preview.structuredContent.rows, []);
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { custom, document } = await openWorkbenchPage(t, saved.structuredContent.url);
  const find = selector => custom.querySelector(selector);
  await t.waitFor(() => assert.ok(find('input')));
  function type(selector, value) {
    find(selector).value = value;
    find(selector).dispatchEvent(new custom.defaultView.Event('input', { bubbles: true }));
  }
  type('#title', title);
  type('#body', body);
  type('#comment', comment);
  const dialog = document.querySelector('dialog');
  async function review(tool, confirm = true) {
    await t.waitFor(() => assert.ok(dialog.open));
    assert.ok(dialog.textContent.includes(tool), dialog.textContent);
    dialog.querySelector(confirm ? '[type=submit]' : '[type=button]').click();
  }
  return { find, type, review, requests };
}

test('the guide form previews locally, confirms both writes and reads back the new issue on the same page', async t => {
  const { find, review, requests } = await openExample(t);
  assert.match(find('#title').labels[0].textContent, /必填/);
  assert.equal(find('#title').required, true);
  assert.ok(find('article').textContent.includes(body));
  assert.ok(find('article').textContent.includes(comment));
  assert.deepEqual(requests, []);
  find('.primary').click();
  await review('issue_write');
  await review('add_issue_comment');
  await t.waitFor(() => assert.match(find('article').textContent, /来自 GitHub 的标题/));
  assert.match(find('article').textContent, /#42/);
  assert.match(find('article').textContent, /1 条评论/);
  assert.deepEqual(requests, [
    { name: 'issue_write', arguments: { ...repository, method: 'create', title, body } },
    { name: 'add_issue_comment', arguments: { ...repository, issue_number: 42, body: comment } },
    { name: 'issue_read', arguments: { ...repository, method: 'get', issue_number: 42 } },
  ]);
});

test('a blank comment creates only the issue and a fresh draft stays local', async t => {
  const { find, type, review, requests } = await openExample(t);
  type('#comment', '');
  find('.primary').click();
  await review('issue_write');
  await t.waitFor(() => assert.match(find('article').textContent, /来自 GitHub 的标题/));
  assert.match(find('article').textContent, /0 条评论/);
  assert.deepEqual(requests.map(r => r.name), ['issue_write', 'issue_read']);
  find('#reset').click();
  for (const field of ['#title', '#body', '#comment']) {
    assert.equal(find(field).value, '');
    assert.equal(find(field).readOnly, false);
  }
  assert.doesNotMatch(find('article').textContent, /#42/);
  type('#title', '另一份草稿');
  find('#reset').click();
  assert.equal(find('#title').value, '');
  assert.equal(requests.length, 2);
});

test('a rejected comment keeps the created issue and retries just the edited comment', async t => {
  const { find, type, review, requests } = await openExample(t, { rejectComment: true });
  find('.primary').click();
  await review('issue_write');
  await review('add_issue_comment');
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /评论被拒绝/));
  assert.match(find('article').textContent, /已创建 #42/);
  assert.ok(find('article').textContent.includes(issueUrl));
  assert.equal(find('#comment').value, comment);
  assert.equal(find('#comment').readOnly, false);
  type('#comment', '补充说明');
  find('.primary').click();
  await review('add_issue_comment');
  await t.waitFor(() => assert.match(find('article').textContent, /1 条评论/));
  assert.deepEqual(requests.map(r => r.name), ['issue_write', 'add_issue_comment', 'add_issue_comment', 'issue_read']);
  assert.deepEqual(requests[2].arguments, { ...repository, issue_number: 42, body: '补充说明' });
});

test('cancelling either review stops the chain with the current draft intact', async t => {
  const { find, type, review, requests } = await openExample(t);
  find('.primary').click();
  await review('issue_write', false);
  await t.waitFor(() => assert.match(find('[role=status]').textContent, /已取消/));
  assert.deepEqual(requests, []);
  assert.equal(find('#title').value, title);
  assert.equal(find('#body').value, body);
  type('#title', '重新编辑');
  find('.primary').click();
  await review('issue_write');
  await review('add_issue_comment', false);
  await t.waitFor(() => assert.match(find('[role=status]').textContent, /已取消/));
  assert.match(find('article').textContent, /#42/);
  assert.equal(find('#comment').value, comment);
  assert.deepEqual(requests.map(r => r.name), ['issue_write']);
  assert.equal(requests[0].arguments.title, '重新编辑');
});

test('a lost receipt stops further writes and prompts verification before another attempt', async t => {
  const { find, review, requests } = await openExample(t, { loseReceipt: true });
  find('.primary').click();
  await review('issue_write');
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /未收到.*核对/));
  assert.equal(find('.primary').hidden, true);
  assert.equal(find('#comment').value, comment);
  assert.deepEqual(requests.map(r => r.name), ['issue_write']);
});

test('a global id alone is insufficient to target a follow-up comment', async t => {
  const { find, review, requests } = await openExample(t, { receipt: { id: '17590' } });
  find('.primary').click();
  await review('issue_write');
  await t.waitFor(() => assert.match(find('[role=alert]').textContent, /编号.*核对/));
  assert.equal(find('.primary').hidden, true);
  assert.deepEqual(requests.map(r => r.name), ['issue_write']);
});

test('the host can discover how to use calls in a custom view', async t => {
  const { client } = await startRunner(t);
  assert.match(client.getInstructions(), /bench\.call/);
  const { tools } = await client.listTools();
  const guide = tools.find(tool => tool.name === 'get_workbench_design');
  assert.match(guide.description, /callExample/);
  const { design } = (await call(client, guide.name)).structuredContent;
  assert.match(design, /bench\.call/);
  assert.match(design, /no-reply/);
});

test('after a failed detail read the user can retry just the read, with or without a posted comment', async t => {
  for (const note of [comment, '']) {
    const { find, type, review, requests } = await openExample(t, { rejectRead: true });
    type('#comment', note);
    find('.primary').click();
    await review('issue_write');
    if (note) await review('add_issue_comment');
    await t.waitFor(() => assert.match(find('[role=alert]').textContent, /读取.*无读取权限/));
    assert.match(find('article').textContent, /已创建 #42/);
    if (note) assert.match(find('article').textContent, /已提交评论/);
    const retry = find('button:not([hidden]).primary');
    assert.match(retry?.textContent ?? '', /重试.*读取/);
    retry.click();
    await t.waitFor(() => assert.match(find('article').textContent, /来自 GitHub 的标题/));
    assert.equal(find('[role=alert]').textContent, '');
    const writes = note ? ['issue_write', 'add_issue_comment'] : ['issue_write'];
    assert.deepEqual(requests.map(r => r.name), [...writes, 'issue_read', 'issue_read']);
  }
});
