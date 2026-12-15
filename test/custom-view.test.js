import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { call, startRunner, startSource, stop } from './helpers.js';

test('a host can discover the design guide, actual shared styles and a mixed workbench example', async t => {
  const { client } = await startRunner(t);
  const { tools } = await client.listTools();
  const guide = tools.find(tool => tool.name === 'get_workbench_design');
  assert.match(guide?.description ?? '', /DESIGN\.md/);
  assert.equal(guide.annotations.readOnlyHint, true);
  const { design, css, example } = (await call(client, guide.name, {})).structuredContent;
  assert.match(design, /columns.*first/i);
  assert.match(design, /selectedKey/);
  assert.match(css, /--accent:/);
  assert.match(example.custom.js, /bench\.select\(/);
  assert.ok(example.columns.length);
});

async function builds(t) {
  const records = [
    { id: 42, branch: 'main', seconds: 120 },
    { id: 43, branch: 'release', seconds: 60 },
  ];
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(records) }],
    }));
  }, { token: 'private-credential' });
  const sources = { ci: { url, headers: { Authorization: 'Bearer private-credential' } } };
  const runner = await startRunner(t, { sources });
  const { example, css } = (await call(runner.client, 'get_workbench_design', {})).structuredContent;
  return { ...runner, sources, records, example, css };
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
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const { window } = new JSDOM(await page.text(), {
    url, runScripts: 'dangerously', virtualConsole: new VirtualConsole(),
    beforeParse(window) { window.MessageChannel = MessageChannel; },
  });
  t.after(() => window.close());
  const { document } = window;
  const frame = document.querySelector('iframe');
  assert.ok(frame, 'an isolated custom view');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  // JSDOM does not load srcdoc or transfer MessagePorts. Run both documents
  // with the browser's message boundary supplied by a real MessageChannel.
  const child = frame.contentWindow;
  child.postMessage = (data, origin, ports) => {
    for (const port of ports) t.after(() => port.close());
    child.dispatchEvent(new child.MessageEvent('message', { source: window, data, ports }));
  };
  child.document.open();
  child.document.write(frame.srcdoc);
  child.document.close();
  return { document, custom: child.document };
}

async function until(check) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(check());
}

test('the full-page script receives filtered data with shared styles and no table or runner credentials', async t => {
  const { client, example, records, css } = await builds(t);
  const { columns, ...workbench } = example;
  records[0].branch = '</script><script>document.body.remove()</script>';
  workbench.custom.js += '\nconst tag = "</script>";';
  const search = '?branch=' + encodeURIComponent(records[0].branch);
  const { document, custom } = await openPage(t, client, workbench, search);
  await until(() => custom.querySelector('button'));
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
  await until(() => custom.querySelectorAll('button').length === 2);
  document.querySelector('[aria-label="选择 42"]').click();
  await until(() => selectedBar() === 'main · 120 秒');
  custom.querySelectorAll('button')[1].click();
  await until(() => picked() === '43' && selectedBar() === 'release · 60 秒');
  change('release');
  await until(() => custom.querySelectorAll('button').length === 1);
  assert.equal(picked(), '43');
  assert.equal(document.querySelectorAll('tbody tr').length, 1);
  assert.equal(document.querySelector('tbody td:nth-child(2)').textContent, 'release');
  change('main');
  await until(() => custom.querySelector('button').textContent === 'main · 120 秒');
  assert.equal(selectedBar(), undefined);
  assert.equal(picked(), undefined);
  assert.equal(document.location.search, '?branch=main');
  change('');
  await until(() => custom.querySelectorAll('button').length === 2);
  assert.equal(picked(), undefined);
  custom.querySelector('button').click();
  await until(() => selectedBar() === 'main · 120 秒');
  custom.querySelector('button').click();
  await until(() => !picked());
});

test('a runtime failure stays local and the table remains usable', async t => {
  const { client, example } = await builds(t);
  example.custom.js = 'throw new Error("Chart data unavailable");';
  const { document } = await openPage(t, client, example);
  await until(() => document.querySelector('[role=alert]')?.textContent.includes('Chart data unavailable'));
  document.querySelector('[aria-label="选择 43"]').click();
  assert.equal(document.querySelector('tbody input:checked').value, '43');
});
