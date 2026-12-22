import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { call, fixtureDirectory, readSelection, startRunner, startSource, stop } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

const first = '019334db-e5ab-703c-a589-acde81231234';
const second = '019334db-e5ab-703c-a589-acde81235678';
const workbench = {
  id: 'branches', title: '构建分支',
  query: { source: 'ci', tool: 'list_builds' },
  columns: [{ label: '分支', path: '/branch' }],
  filters: [{ id: 'branch', label: '分支', path: '/branch' }],
};

async function setup(t, { exitCode = 0, installed = true } = {}) {
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: '[{"branch":"main"},{"branch":"release"}]' }],
    }));
  });
  const dataDir = await fixtureDirectory(t);
  const log = join(dataDir, 'queue.jsonl');
  await writeFile(log, '');
  if (installed) await writeFile(join(dataDir, 'codex'), `#!${process.execPath}
require('node:fs').appendFileSync(process.env.LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
process.exitCode = ${exitCode};
`, { mode: 0o755 });
  const commands = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const config = { sources: { ci: { url } }, dataDir, env: { PATH: dataDir, LOG: log } };
  const runner = await startRunner(t, config);
  const codex = new Client({ name: 'codex-mcp-client', version: '0.155.1' });
  await codex.connect(new StreamableHTTPClientTransport(new URL('/mcp', runner.url), {
    requestInit: { headers: { 'User-Agent': 'codex-mcp-client/0.155.1' } },
  }));
  t.after(() => codex.close());
  return { ...runner, codex, commands, config };
}

test('only the calling Codex conversation gets a temporary link on save and open', async t => {
  const { client, codex, url } = await setup(t);
  const { id, title } = workbench;
  const stable = { id, title, url: url + '/workbenches/branches' };
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const open = { name: 'open_workbench', arguments: { id } };
  const reopened = await codex.callTool({ ...open, _meta: { threadId: second } });
  for (const result of [saved, reopened]) {
    assert.equal(result.isError, undefined, result.content[0].text);
    const { url, collaborationUrl } = result.structuredContent;
    assert.equal(url, stable.url);
    assert.ok(collaborationUrl?.startsWith(url + '?'), result.content[0].text);
    assert.ok(result.content[0].text.includes(`](${collaborationUrl})`));
    assert.doesNotMatch(JSON.stringify(result), new RegExp(first + '|' + second));
  }
  assert.notEqual(saved.structuredContent.collaborationUrl, reopened.structuredContent.collaborationUrl);
  assert.deepEqual((await call(codex, 'list_workbenches')).structuredContent.workbenches, [stable]);
  assert.deepEqual((await call(codex, 'get_workbench', { id })).structuredContent.workbench, workbench);
  assert.equal((await codex.callTool(open)).structuredContent.collaborationUrl, undefined);
  assert.equal((await codex.callTool({ ...open, _meta: { threadId: 'unknown' } })).structuredContent.collaborationUrl, undefined);
  assert.equal((await client.callTool({ ...open, _meta: { threadId: first } })).structuredContent.collaborationUrl, undefined);
});

function compose(document, message) {
  document.querySelector('#ask-agent').click();
  const question = document.querySelector('#question');
  const form = question.form;
  assert.equal(form.hidden, false);
  const submit = form.querySelector('[type=submit]');
  assert.equal(submit.disabled, true);
  question.value = message;
  question.dispatchEvent(new document.defaultView.Event('input'));
  assert.equal(submit.disabled, false);
  return { question, submit, status: form.querySelector('#ask-status') };
}

test('saving and reopening the same workbench sends each question only to its own conversation', async t => {
  const { codex, commands } = await setup(t);
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const reopened = await codex.callTool({ name: 'open_workbench', arguments: { id: workbench.id }, _meta: { threadId: second } });
  const a = await openWorkbenchPage(t, saved.structuredContent.collaborationUrl);
  const b = await openWorkbenchPage(t, reopened.structuredContent.collaborationUrl);
  const expected = [];
  for (const [{ document }, thread, text] of [[a, first, "  $HOME '发布'\n这次正常吗？ "], [b, second, '在哪个分支？']]) {
    assert.equal(document.location.href, saved.structuredContent.url);
    assert.ok(document.querySelector('#ask').textContent.includes(thread.slice(-6)));
    assert.ok(!document.documentElement.outerHTML.includes(thread));
    const { question, submit, status } = compose(document, text);
    assert.match(submit.textContent, /发送.*Codex/);
    assert.deepEqual(await commands(), expected);
    submit.click();
    assert.equal(submit.disabled, true);
    submit.click();
    await t.waitFor(() => assert.match(status.textContent, /Codex 已受理.*原对话/), { timeout: 5000 });
    assert.equal(question.value, '');
    assert.equal(submit.disabled, true);
    expected.push(['queue', '--thread', thread, '--message', '工作台：branches\n\n' + text]);
    assert.deepEqual(await commands(), expected);
  }
  const bookmark = await openWorkbenchPage(t, a.document.location.href);
  assert.match(compose(bookmark.document, '普通收藏').submit.textContent, /复制问题/);
});

test('Codex can retrieve a selection-only message and the page clears it on acceptance', async t => {
  const { codex, commands } = await setup(t);
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const { document } = await openWorkbenchPage(t, saved.structuredContent.collaborationUrl);
  document.querySelector('#annotate').click();
  document.querySelector('tbody td').click();
  const submit = document.querySelector('#ask [type=submit]');
  submit.click();
  document.querySelector('tbody tr:nth-child(2) td').click();
  assert.match(document.querySelector('#selection').value, /main/);
  await t.waitFor(() => assert.match(document.querySelector('#ask-status').textContent, /Codex 已受理/), { timeout: 5000 });
  assert.equal(document.querySelector('#selection').value, '');
  assert.equal(submit.disabled, true);
  const [command] = await commands();
  assert.deepEqual(command.slice(0, 4), ['queue', '--thread', first, '--message']);
  const { structuredContent } = await readSelection(codex, command[4]);
  assert.equal(structuredContent.value, 'main');
  assert.deepEqual(structuredContent.filters, {});
});

test('Codex and fallback copy receive the same reviewed excerpt when sending fails', async t => {
  const { codex, commands } = await setup(t, { exitCode: 1 });
  const custom = {
    html: '<button>引用构建记录</button>',
    js: `document.querySelector('button').onclick = () =>
      bench.quote('构建用了 60 秒', { title: '构建记录', url: 'https://example.test/43', query: 'release' });`,
  };
  const saved = await codex.callTool({
    name: 'save_workbench', arguments: { workbench: { ...workbench, rowKey: '/branch', custom } }, _meta: { threadId: first },
  });
  const { document, custom: view } = await openWorkbenchPage(t, saved.structuredContent.collaborationUrl);
  const { question, submit, status } = compose(document, '正常吗？');
  await t.waitFor(() => assert.ok(view.querySelector('button')));
  view.querySelector('button').click();
  const preview = document.querySelector('#selection');
  await t.waitFor(() => assert.match(preview.value, /构建用了 60 秒/));
  assert.deepEqual(await commands(), []);
  submit.click();
  view.defaultView.bench.quote('另外一条记录');
  await t.waitFor(() => assert.match(status.textContent, /无法确认/), { timeout: 5000 });
  assert.match(preview.value, /构建用了 60 秒/);
  assert.equal(question.value, '正常吗？');
  document.querySelector('#copy-question').click();
  await t.waitFor(() => assert.match(status.textContent, /手动复制/));
  const [command] = await commands();
  for (const message of [command[4], document.activeElement.value]) {
    assert.doesNotMatch(message, /构建用了|example.test/);
    assert.deepEqual((await readSelection(codex, message)).structuredContent, {
      type: 'quote', workbench: 'branches', text: '构建用了 60 秒', title: '构建记录', url: 'https://example.test/43', query: 'release',
    });
  }
});

test('GET filtering keeps the collapsed draft and conversation while the filtered bookmark stays unbound', async t => {
  const { codex, commands } = await setup(t);
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const { document } = await openWorkbenchPage(t, saved.structuredContent.collaborationUrl);
  compose(document, '和发布分支有什么区别？');
  document.querySelector('#annotate').click();
  document.querySelector('tbody td').click();
  document.querySelector('#ask-agent').click();
  const filter = document.querySelector('select');
  filter.value = 'release';
  filter.form.querySelector('button').click();
  await t.waitFor(() => assert.equal(document.location.search, '?branch=release'));
  assert.equal(document.querySelector('tbody td').textContent, 'release');
  assert.equal(document.querySelector('#ask').hidden, true);
  document.querySelector('#ask-agent').click();
  assert.ok(document.querySelector('#ask').textContent.includes(first.slice(-6)));
  assert.equal(document.querySelector('#question').value, '和发布分支有什么区别？');
  assert.match(document.querySelector('#selection').value, /main/);
  document.querySelector('#ask [type=submit]').click();
  await t.waitFor(() => assert.match(document.querySelector('#ask-status').textContent, /Codex 已受理/), { timeout: 5000 });
  const [command] = await commands();
  assert.equal(command[2], first);
  const { structuredContent } = await readSelection(codex, command[4]);
  assert.equal(structuredContent.value, 'main');
  assert.deepEqual(structuredContent.filters, {});
  const bookmark = await openWorkbenchPage(t, document.location.href);
  assert.match(compose(bookmark.document, '仅发布分支').submit.textContent, /复制问题/);
});

test('when queue fails, the draft remains editable and can be copied without retrying', async t => {
  const { codex, commands } = await setup(t, { exitCode: 1 });
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const { document } = await openWorkbenchPage(t, saved.structuredContent.collaborationUrl);
  const { question, submit, status } = compose(document, '再看看发布分支');
  document.querySelector('#annotate').click();
  document.querySelector('tbody tr:nth-child(2) td').click();
  submit.click();
  await t.waitFor(() => assert.match(status.textContent, /无法确认.*核对.*复制/), { timeout: 5000 });
  assert.equal(status.getAttribute('role'), 'alert');
  assert.equal(question.value, '再看看发布分支');
  assert.equal(question.readOnly, false);
  assert.equal(submit.disabled, false);
  document.querySelector('#copy-question').click();
  await t.waitFor(() => assert.match(status.textContent, /手动复制.*粘贴/));
  assert.equal(status.getAttribute('role'), 'alert');
  const manual = document.activeElement.value;
  assert.ok(manual.endsWith('再看看发布分支'));
  assert.match(document.querySelector('#selection').value, /release/);
  for (const message of [(await commands())[0][4], manual]) {
    const snapshot = await readSelection(codex, message);
    assert.equal(snapshot.structuredContent.value, 'release');
  }
  assert.equal((await commands()).length, 1);
  question.dispatchEvent(new document.defaultView.Event('input'));
  assert.equal(status.getAttribute('role'), 'status');
});

test('if a link expires while composing, the draft switches to copy and the original link stays unbound', async t => {
  const { codex, commands } = await setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const { collaborationUrl } = saved.structuredContent;
  const { document } = await openWorkbenchPage(t, collaborationUrl);
  const { question, submit, status } = compose(document, '这次发布顺利吗？');
  t.mock.timers.tick(8 * 60 * 60_000);
  submit.click();
  await t.waitFor(() => assert.match(status.textContent, /已失效.*复制/));
  assert.equal(question.value, '这次发布顺利吗？');
  assert.match(submit.textContent, /复制问题/);
  assert.ok(!question.form.textContent.includes(first.slice(-6)));
  const reopened = await openWorkbenchPage(t, collaborationUrl);
  assert.match(compose(reopened.document, '已过期').submit.textContent, /复制问题/);
  assert.deepEqual(await commands(), []);
});

test('a missing Codex executable is reported as unsent and copy still works', async t => {
  const { codex } = await setup(t, { installed: false });
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const { document } = await openWorkbenchPage(t, saved.structuredContent.collaborationUrl);
  const { question, submit, status } = compose(document, '最近有变化吗？');
  submit.click();
  await t.waitFor(() => assert.match(status.textContent, /无法启动 Codex.*未发送.*复制/));
  let clipboard;
  document.defaultView.navigator.clipboard = { async writeText(text) { clipboard = text; } };
  document.querySelector('#copy-question').click();
  await t.waitFor(() => assert.match(status.textContent, /已复制.*粘贴/));
  assert.equal(clipboard, '工作台：branches\n\n最近有变化吗？');
  assert.equal(question.value, '最近有变化吗？');
});

test('after restart an old link explains why it only offers copy', async t => {
  const { codex, server, config, commands } = await setup(t);
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const port = server.address().port;
  await stop(server);
  await startRunner(t, { ...config, port });
  const { document } = await openWorkbenchPage(t, saved.structuredContent.collaborationUrl);
  assert.match(document.querySelector('#ask-status').textContent, /已失效.*复制/);
  assert.equal(document.location.href, saved.structuredContent.url);
  assert.match(compose(document, '重启了').submit.textContent, /复制问题/);
  assert.deepEqual(await commands(), []);
});

test('the page cannot supply a recipient or reuse a handoff for another workbench', async t => {
  const { codex, commands, url } = await setup(t);
  const saved = await codex.callTool({ name: 'save_workbench', arguments: { workbench }, _meta: { threadId: first } });
  const handoff = new URL(saved.structuredContent.collaborationUrl).searchParams.get('_codex');
  const send = (id, fields) => fetch(`${url}/workbenches/${id}/send`, {
    method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '不要转发', ...fields }),
  });
  assert.equal((await send('other', { handoff })).status, 410);
  assert.equal((await send(workbench.id, { handoff: first })).status, 410);
  assert.equal((await send(workbench.id, { handoff, threadId: second })).status, 400);
  assert.deepEqual(await commands(), []);
});
