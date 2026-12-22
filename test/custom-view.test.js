import assert from 'node:assert/strict';
import test from 'node:test';
import { openWorkbenchPage } from './workbench-page.js';
import { z } from 'zod';
import { call, copySelection, startRunner, startSource, stop } from './helpers.js';

test('a host can discover the design guide, actual shared styles and a mixed workbench example', async t => {
  const { client } = await startRunner(t);
  const { tools } = await client.listTools();
  const guide = tools.find(tool => tool.name === 'get_workbench_design');
  assert.match(guide?.description ?? '', /DESIGN\.md/);
  assert.equal(guide.annotations.readOnlyHint, true);
  const { design, css, example } = (await call(client, guide.name, {})).structuredContent;
  assert.match(design, /columns.*first/i);
  assert.match(design, /selectedKey/);
  for (const name of ['--accent', '--font-title', '--font-body', '--space', '--radius', '.bench-list', '.bench-form']) {
    assert.ok(design.includes(name), 'The guide should explain ' + name);
    assert.ok(css.includes(name), 'Shared styles should supply ' + name);
  }
  for (const control of ['标注', '问 Agent']) {
    assert.ok(design.includes(control));
    assert.ok(!example.custom.html.includes(control));
  }
  assert.match(example.custom.js, /bench\.select\(/);
  assert.ok(example.columns.length);
});

async function builds(t) {
  const writes = [];
  const records = [
    { id: 42, branch: 'main', seconds: 120 },
    { id: 43, branch: 'release', seconds: 60 },
  ];
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(records) }],
    }));
    mcp.registerTool('add_note', {
      inputSchema: { project: z.string(), build: z.number(), note: z.string().min(1).nullable() },
    }, args => {
      writes.push(args);
      return { content: [], structuredContent: { saved: true } };
    });
  }, { token: 'private-credential' });
  const sources = { ci: { url, headers: { Authorization: 'Bearer private-credential' }, write: ['add_note'] } };
  const runner = await startRunner(t, { sources });
  const guide = (await call(runner.client, 'get_workbench_design', {})).structuredContent;
  return { ...runner, sources, records, writes, ...guide };
}

test('a host can preview the mixed example and edit its full saved definition in place after restart', async t => {
  const { client, example, records, dataDir, sources, server } = await builds(t);
  const preview = await call(client, 'preview_workbench_draft', { workbench: example });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  assert.deepEqual(preview.structuredContent.rows[1], { key: '43', cells: ['release', 60], record: records[1] });
  const saved = await call(client, 'save_workbench', { workbench: example });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const port = server.address().port;
  await client.close();
  await stop(server);
  const restarted = await startRunner(t, { dataDir, sources, port });
  const read = await call(restarted.client, 'get_workbench', { id: example.id });
  assert.deepEqual(read.structuredContent, { workbench: example });
  const { workbench } = read.structuredContent;
  workbench.title = '更新耗时';
  const edited = await call(restarted.client, 'save_workbench', { workbench });
  assert.equal(edited.structuredContent.url, saved.structuredContent.url);
  records[0].branch = 'latest';
  const reopened = await (await fetch(saved.structuredContent.url)).text();
  assert.match(reopened, /更新耗时/);
  assert.match(reopened, /latest/);
  assert.doesNotMatch(reopened, /private-credential/);
});

test('with no records, invalid fixed arguments cannot replace a saved workbench', async t => {
  const { client, actionExample, records, writes } = await builds(t);
  records.length = 0;
  const saved = await call(client, 'save_workbench', { workbench: actionExample });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const draft = structuredClone(actionExample);
  draft.actions[0].args.project = 123;
  for (const tool of ['preview_workbench_draft', 'save_workbench']) {
    const invalid = await call(client, tool, { workbench: draft });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /project/);
  }
  const read = await call(client, 'get_workbench', { id: actionExample.id });
  assert.deepEqual(read.structuredContent.workbench, actionExample);
  assert.deepEqual(writes, []);
});

test('preview and save locate a script error without replacing or executing the saved view', async t => {
  const { client, example } = await builds(t);
  const workbench = { ...example, custom: { ...example.custom, js: 'throw new Error("browser only");' } };
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const broken = { ...workbench, custom: { ...workbench.custom, js: 'const start = 0;\nlet = ;' } };
  for (const tool of ['preview_workbench_draft', 'save_workbench']) {
    const invalid = await call(client, tool, { workbench: broken });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /custom\.js:2/);
  }
  const read = await call(client, 'get_workbench', { id: example.id });
  assert.deepEqual(read.structuredContent.workbench, workbench);
});

test('the host can locate a broken markup fragment or stylesheet before saving', async t => {
  const { client, example } = await builds(t);
  for (const [field, code] of [['html', '<h2>Title</h2>\n<p class="'], ['css', 'h2 {}\np {']]) {
    const workbench = { ...example, custom: { ...example.custom, [field]: code } };
    const invalid = await call(client, 'save_workbench', { workbench });
    assert.equal(invalid.isError, true);
    assert.ok(invalid.content[0].text.includes('custom.' + field + ':2'), invalid.content[0].text);
  }
  assert.deepEqual((await call(client, 'list_workbenches')).structuredContent.workbenches, []);
});

test('unclosed controls cannot swallow the next input, while option end tags remain optional', async t => {
  const { client, example } = await builds(t);
  example.custom.html += '<label>分支<select><option>main<option>release</select></label>';
  const saved = await call(client, 'save_workbench', { workbench: example });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const draft = structuredClone(example);
  draft.custom.html += '\n<button>开始</span><label>备注<textarea></textarea></label>';
  const invalid = await call(client, 'save_workbench', { workbench: draft });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /custom\.html:2.*button/);
  const read = await call(client, 'get_workbench', { id: example.id });
  assert.deepEqual(read.structuredContent.workbench, example);
});

test('a full custom draft needs no table columns and still requires stable record identity', async t => {
  const { client, example, records } = await builds(t);
  const { columns, ...workbench } = example;
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  assert.deepEqual(preview.structuredContent.rows[0], { key: '42', cells: [], record: records[0] });
  for (const field of ['custom', 'rowKey']) {
    const invalid = await call(client, 'save_workbench', { workbench: { ...workbench, [field]: undefined } });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, field === 'custom' ? /columns/ : /rowKey/);
  }
});

async function openPage(t, client, workbench, search = '') {
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const url = saved.structuredContent.url + search;
  return openWorkbenchPage(t, url);
}

test('the build duration example suggests how to find records when a branch is empty', async t => {
  const { client, example } = await builds(t);
  const { custom } = await openPage(t, client, example, '?branch=archived');
  await t.waitFor(() => assert.match(custom.querySelector('#chart').textContent, /暂无记录.*全部/));
});

test('a question can be copied verbatim from a table without a row key, a mixed view or a full custom view', async t => {
  const { client, example } = await builds(t);
  const { custom, rowKey, ...table } = example;
  const { columns, ...full } = example;
  for (const workbench of [table, example, full]) {
    const { document } = await openPage(t, client, workbench, '?branch=release');
    const { navigator, Event } = document.defaultView;
    let clipboard;
    navigator.clipboard = { async writeText(text) { clipboard = text; } };
    const question = document.querySelector('textarea');
    assert.ok(question?.labels.length, 'a labelled question field');
    assert.equal(question.form.hidden, true);
    assert.equal(document.querySelector('header h1').textContent, workbench.title);
    document.querySelector('#ask-agent').click();
    assert.equal(question.form.hidden, false);
    assert.equal(document.activeElement, question);
    const copy = question.form.querySelector('[type=submit]');
    assert.match(copy.textContent, /复制问题/);
    assert.equal(copy.disabled, true);
    question.value = '  \n ';
    question.dispatchEvent(new Event('input'));
    assert.equal(copy.disabled, true);

    question.value = '  哪次构建最慢？\n请说明原因。  ';
    question.dispatchEvent(new Event('input'));
    copy.click();
    await t.waitFor(() => assert.match(question.form.querySelector('[role=status]').textContent, /已复制.*粘贴/));
    assert.equal(clipboard, '工作台：build-duration\n\n  哪次构建最慢？\n请说明原因。  ');
    assert.equal(document.location.search, '?branch=release');
  }
});

test('a blocked clipboard leaves a selectable message and an editable question', async t => {
  const { client, example } = await builds(t);
  const { document } = await openPage(t, client, example);
  const { navigator, Event, DOMException } = document.defaultView;
  navigator.clipboard = { async writeText() { throw new DOMException('Denied', 'NotAllowedError'); } };
  document.querySelector('#ask-agent').click();
  const question = document.querySelector('textarea');
  question.value = '为什么变慢了？';
  question.dispatchEvent(new Event('input'));
  question.form.querySelector('[type=submit]').click();
  const status = question.form.querySelector('[role=status]');
  await t.waitFor(() => assert.match(status.textContent, /手动复制.*粘贴/));
  const manual = document.activeElement;
  assert.equal(manual.hidden, false);
  assert.equal(manual.value.slice(manual.selectionStart, manual.selectionEnd), '工作台：build-duration\n\n为什么变慢了？');
  assert.equal(question.value, '为什么变慢了？');
  question.value = '按分支对比';
  question.dispatchEvent(new Event('input'));
  assert.equal(manual.hidden, true);
  assert.doesNotMatch(status.textContent, /手动复制/);
});

test('the full-page script receives filtered data with shared styles and no table or runner credentials', async t => {
  const { client, example, records, css } = await builds(t);
  const { columns, ...workbench } = example;
  records[0].branch = '</script><script>document.body.remove()</script>';
  workbench.custom.js += '\nconst tag = "</script>";';
  const search = '?branch=' + encodeURIComponent(records[0].branch);
  const { document, custom } = await openPage(t, client, workbench, search);
  await t.waitFor(() => assert.ok(custom.querySelector('button')));
  assert.equal(document.querySelector('table'), null);
  assert.equal(document.querySelector('h1').textContent, example.title);
  assert.equal(custom.querySelectorAll('button').length, 1);
  assert.equal(custom.querySelector('button').textContent, records[0].branch + ' · 120 秒');
  for (const doc of [document, custom]) {
    assert.ok(doc.head.textContent.includes(css));
    assert.doesNotMatch(doc.documentElement.outerHTML, /private-credential/);
  }
});

test('the table and custom chart share live selection and filtering clears exactly the hidden selection', async t => {
  const { client, example } = await builds(t);
  const { document, custom } = await openPage(t, client, example);
  const picked = () => document.querySelector('tbody input:checked')?.value;
  const selectedBar = () => custom.querySelector('[aria-pressed=true]')?.textContent;
  const filter = document.querySelector('select');
  function change(value) {
    filter.value = value;
    filter.dispatchEvent(new document.defaultView.Event('change'));
  }
  await t.waitFor(() => assert.equal(custom.querySelectorAll('button').length, 2));
  document.querySelector('[aria-label="选择 42"]').click();
  await t.waitFor(() => assert.equal(selectedBar(), 'main · 120 秒 · 已选中'));
  const release = custom.querySelectorAll('button')[1];
  release.focus();
  release.click();
  await t.waitFor(() => assert.equal(selectedBar(), 'release · 60 秒 · 已选中'));
  assert.equal(custom.activeElement.getAttribute('aria-pressed'), 'true', 'Focus stays on the selected bar');
  assert.equal(picked(), '43');
  change('release');
  await t.waitFor(() => assert.equal(custom.querySelectorAll('button').length, 1));
  assert.equal(picked(), '43');
  assert.equal(document.querySelectorAll('tbody tr').length, 1);
  assert.equal(document.querySelector('tbody td:nth-child(2)').textContent, 'release');
  change('main');
  await t.waitFor(() => assert.equal(custom.querySelector('button').textContent, 'main · 120 秒'));
  assert.equal(selectedBar(), undefined);
  assert.equal(picked(), undefined);
  assert.equal(document.location.search, '?branch=main');
  change('');
  await t.waitFor(() => assert.equal(custom.querySelectorAll('button').length, 2));
  assert.equal(picked(), undefined);
  custom.querySelector('button').click();
  await t.waitFor(() => assert.equal(selectedBar(), 'main · 120 秒 · 已选中'));
  custom.querySelector('button').click();
  await t.waitFor(() => assert.equal(picked(), undefined));
});

test('a runtime failure stays local and the table remains usable', async t => {
  const { client, example } = await builds(t);
  example.custom.js = 'throw new Error("Chart data unavailable");';
  const { document } = await openPage(t, client, example);
  await t.waitFor(() => assert.match(document.querySelector('#custom [role=alert]')?.textContent, /Chart data unavailable/));
  document.querySelector('[aria-label="选择 43"]').click();
  assert.equal(document.querySelector('tbody input:checked').value, '43');
});

test('a mixed table button reviews its own row and fixed arguments before writing', async t => {
  const { client, example, actionExample, writes } = await builds(t);
  actionExample.custom = example.custom;
  const [action] = actionExample.actions;
  delete action.inputArgs;
  action.args.note = 'Checked';
  const { document } = await openPage(t, client, actionExample);
  document.querySelector('[aria-label="选择 42"]').click();
  const actionButton = document.querySelector('tbody tr:nth-child(2) button');
  document.querySelector('header [aria-pressed]').click();
  actionButton.click();
  assert.equal(document.querySelector('dialog').open, false);
  assert.equal(document.querySelector('tbody input:checked').value, '42');
  assert.deepEqual(writes, []);
  assert.match(document.querySelector('#selection').value, /添加备注.*43/);
  const { read } = await copySelection(t, document, client);
  const selection = (await read()).structuredContent;
  assert.equal(selection.value, '添加备注');
  assert.equal(selection.rowKey, '43');
  document.querySelector('#cancel-annotation').click();
  actionButton.click();
  const dialog = document.querySelector('dialog[open]');
  assert.ok(dialog);
  assert.match(dialog.textContent, /添加备注.*43.*ci.*add_note.*Checked/s);
  assert.equal(document.querySelector('tbody input:checked').value, '43');
  const form = dialog.querySelector('form');
  const headers = { Origin: document.location.origin };
  const unreviewed = await fetch(form.action, { method: 'POST', headers });
  assert.equal(unreviewed.ok, false);
  assert.deepEqual(writes, []);
  const result = await fetch(form.action, {
    method: form.method, headers, body: new URLSearchParams(new document.defaultView.FormData(form)),
  });
  assert.match(await result.text(), /备注已保存/);
  assert.deepEqual(writes, [{ project: 'release', build: 43, note: 'Checked' }]);
});

test('the example confirms the selected row and submits text to a nullable argument', async t => {
  const { client, actionExample, writes } = await builds(t);
  assert.ok(actionExample);
  const { document, custom } = await openPage(t, client, actionExample);
  assert.equal(document.querySelector('tbody form'), null);
  await t.waitFor(() => assert.ok(custom.querySelector('#chart button')));
  custom.querySelector('#chart button').click();
  await t.waitFor(() => assert.equal(document.querySelector('tbody input:checked')?.value, '42'));
  assert.match(custom.querySelector('textarea').labels[0].textContent, /必填/);
  custom.querySelector('textarea').value = 'review <run>\n& retry';
  custom.querySelector('.primary').click();
  await t.waitFor(() => assert.ok(document.querySelector('dialog[open]')));
  const dialog = document.querySelector('dialog');
  for (const expected of ['ci', 'add_note', 'release', '42', 'review <run>\n& retry']) {
    assert.ok(dialog.textContent.includes(expected), expected);
  }
  dialog.querySelector('[type=button]').click();
  assert.equal(dialog.open, false);
  assert.deepEqual(writes, []);

  custom.querySelector('.primary').click();
  await t.waitFor(() => assert.ok(dialog.open));
  const form = dialog.querySelector('form');
  const response = await fetch(form.action, {
    method: form.method,
    headers: { Origin: document.location.origin },
    body: new URLSearchParams(new document.defaultView.FormData(form)),
  });
  assert.match(await response.text(), /备注已保存/);
  assert.deepEqual(writes, [{ project: 'release', build: 42, note: 'review <run>\n& retry' }]);
});

test('a full custom view cannot replace the selection or inputs during confirmation', async t => {
  const { client, actionExample, writes } = await builds(t);
  const { columns, ...workbench } = actionExample;
  const { document, custom } = await openPage(t, client, workbench);
  await t.waitFor(() => assert.ok(custom.querySelector('#chart button')));
  const { bench } = custom.defaultView;
  bench.select('42');
  bench.requestAction('add-note', { note: 'reviewed' });
  bench.select('43');
  bench.requestAction('add-note', { note: 'substitution' });
  const dialog = document.querySelector('dialog');
  await t.waitFor(() => assert.ok(dialog.open));
  assert.match(dialog.textContent, /42.*reviewed/s);
  const form = dialog.querySelector('form');
  assert.equal(new URL(form.action).searchParams.get('row'), '42');
  assert.doesNotMatch(form.elements.request.value, /substitution/);
  form.addEventListener('submit', event => event.preventDefault());
  const submit = dialog.querySelector('[type=submit]');
  submit.click();
  assert.equal(submit.disabled, true);
  assert.deepEqual(writes, []);
});

test('invalid requests for custom actions never reach confirmation', async t => {
  const { client, actionExample, writes } = await builds(t);
  const { document, custom } = await openPage(t, client, actionExample, '?branch=main');
  await t.waitFor(() => assert.ok(custom.querySelector('#chart button')));
  const { bench } = custom.defaultView;
  const error = () => document.querySelector('main > [role=alert]')?.textContent;
  bench.select('43');
  bench.requestAction('add-note', { note: 'filtered out' });
  await t.waitFor(() => assert.match(error(), /选择记录/));
  bench.select('42');
  bench.requestAction('other', { note: 'unavailable' });
  await t.waitFor(() => assert.match(error(), /未声明/));
  bench.requestAction('add-note', { note: 'ignored', project: 'other' });
  await t.waitFor(() => assert.match(error(), /project/));
  bench.requestAction('add-note', { note: 7 });
  await t.waitFor(() => assert.match(error(), /note/));
  assert.equal(document.querySelector('dialog').open, false);
  assert.deepEqual(writes, []);
});
