import assert from 'node:assert/strict';
import test from 'node:test';
import { openWorkbenchPage } from './workbench-page.js';
import { assertInvalidWorkbench, call, startBuilds, startRunner } from './helpers.js';

const fields = [{ label: '分支', path: '/branch' }, { label: '结果', path: '/status' }];
const workbench = {
  id: 'builds', title: '发布排查',
  query: { source: 'ci', tool: 'list_builds' },
  rowKey: '/id',
  preset: { type: 'list', label: '最近构建', fields },
};

function builds(t) {
  return startBuilds(t, [
    { id: 42, branch: 'main', status: '成功', log: '完毕' },
    { id: 43, branch: 'release', status: '失败', log: '找不到文件' },
  ]);
}

test('an agent can preview a preset list, save its definition and reopen with fresh records', async t => {
  const { client, records } = await builds(t);
  const preview = await call(client, 'preview_workbench_draft', { workbench });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  assert.deepEqual(preview.structuredContent.preset, workbench.preset);
  assert.deepEqual(preview.structuredContent.rows[1].record, records[1]);
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const { id } = workbench;
  const definition = await call(client, 'get_workbench', { id });
  assert.deepEqual(definition.structuredContent.workbench, workbench);
  records[1].status = '重试中';
  const reopened = await call(client, 'open_workbench', { id });
  assert.equal(reopened.structuredContent.url, saved.structuredContent.url);
  assert.equal(reopened.structuredContent.rows[1].record.status, '重试中');
});

test('a saved table keeps long filter values intact and scrolls within its own area', async t => {
  const { client, records } = await builds(t);
  const { preset, ...base } = workbench;
  const branch = 'fix/' + 'x'.repeat(120);
  records[1].branch = branch;
  const saved = await call(client, 'save_workbench', { workbench: {
    ...base, columns: fields, filters: [{ id: 'branch', ...fields[0] }],
  } });
  const { document } = await openWorkbenchPage(t, saved.structuredContent.url + '?branch=' + encodeURIComponent(branch));
  const select = document.querySelector('select');
  assert.equal(select.value, branch);
  assert.equal(document.querySelector('tbody td').textContent, branch);
  assert.equal(document.defaultView.getComputedStyle(select).minWidth, '0');
  assert.equal(document.defaultView.getComputedStyle(document.querySelector('table').parentElement).overflow, 'auto');
});

const split = {
  type: 'split', children: [
    workbench.preset,
    { type: 'stack', children: [
      { type: 'row', children: [
        { type: 'text', value: '运行结果' }, { type: 'status', path: '/status' },
      ] },
      { type: 'grid', children: [
        { type: 'detail', label: '构建详情', fields }, { type: 'text', label: '日志', path: '/log' },
      ] },
    ] },
  ],
};

async function save(client, preset) {
  const saved = await call(client, 'save_workbench', { workbench: { ...workbench, preset } });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  return saved.structuredContent.url;
}

const output = { type: 'custom', label: '概览', html: '<output></output>', js: 'void 0' };

test('multiple custom components in nested layouts survive preview, save and reopen without executing their scripts', async t => {
  const { client } = await builds(t);
  const preset = { type: 'tabs', tabs: [
    { label: '图表', content: { type: 'split', children: [
      output, { ...output, label: '日志', js: 'throw new Error("browser only")' },
    ] } },
  ] };
  const preview = await call(client, 'preview_workbench_draft', { workbench: { ...workbench, preset } });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  const url = await save(client, preset);
  const { id } = workbench;
  const reopened = await call(client, 'open_workbench', { id });
  assert.equal(reopened.structuredContent.url, url);
  const saved = await call(client, 'get_workbench', { id });
  assert.deepEqual(saved.structuredContent.workbench.preset, preset);
});

test('a broken custom component leaves the list and a second component in sync across tabs', async t => {
  const { client } = await builds(t);
  const log = { ...output, html: '<output class="bench-row"></output>', js: `
    bench.subscribe(({ rows, selectedKey }) => {
      document.querySelector('output').textContent = rows.find(row => row.key === selectedKey)?.record.log ?? '未选择';
    });` };
  const preset = { type: 'split', children: [
    workbench.preset,
    { type: 'tabs', tabs: [
      { label: '图表', content: { ...output, js: 'throw new Error("图表绘制失败")' } },
      { label: '日志', content: log },
    ] },
  ] };
  const { document, customs } = await openWorkbenchPage(t, await save(client, preset));
  const [, preview] = customs;
  assert.ok(preview);
  await t.waitFor(() => assert.match(document.querySelector('[role=tabpanel] [role=alert]').textContent, /图表绘制失败/));
  document.querySelectorAll('.bench-list button')[1].click();
  document.querySelectorAll('[role=tab]')[1].click();
  await t.waitFor(() => assert.equal(preview.querySelector('output').textContent, '找不到文件'));
  assert.equal(preview.defaultView.getComputedStyle(preview.querySelector('output')).display, 'flex');
  document.querySelector('#clear').click();
  await t.waitFor(() => assert.equal(preview.querySelector('output').textContent, '未选择'));
});

test('selecting a build updates all its details, status and text, and keeps focus on the list', async t => {
  const { client } = await builds(t);
  const { document } = await openWorkbenchPage(t, await save(client, split));
  const choices = document.querySelectorAll('main section button');
  const detail = document.querySelector('section dl');
  assert.match(document.querySelector('section').textContent, /请选择一条记录/);
  choices[0].click();
  assert.match(detail.textContent, /main/);
  assert.match(document.querySelector('section [role=status]').textContent, /成功/);
  choices[1].focus();
  choices[1].click();
  assert.equal(document.activeElement, choices[1]);
  assert.equal(choices[0].getAttribute('aria-pressed'), 'false');
  assert.equal(choices[1].getAttribute('aria-pressed'), 'true');
  assert.match(detail.textContent, /release/);
  assert.match(document.querySelector('section [role=status]').textContent, /失败/);
  assert.match(document.querySelector('section').textContent, /运行结果.*找不到文件/s);
  document.querySelector('#clear').click();
  assert.doesNotMatch(detail.textContent, /release/);
});

test('a missing optional field can use its fallback on every build', async t => {
  const { client } = await builds(t);
  const preset = { type: 'stack', children: [
    workbench.preset, { type: 'text', bind: { selected: '/summary', fallback: '暂无摘要' } },
  ] };
  const preview = await call(client, 'preview_workbench_draft', { workbench: { ...workbench, preset } });
  assert.equal(preview.isError, undefined, preview.content[0].text);
  const { document } = await openWorkbenchPage(t, await save(client, preset));
  document.querySelector('.bench-list button').click();
  assert.equal(document.querySelector('.bench-text').textContent, '暂无摘要');
});

test('arrow keys switch tabs without losing the selected build', async t => {
  const { client } = await builds(t);
  const preset = { type: 'tabs', label: '构建', tabs: [
    { label: '记录', content: workbench.preset }, { label: '日志', content: { type: 'text', path: '/log' } },
  ] };
  const { document } = await openWorkbenchPage(t, await save(client, preset));
  const [list, log] = document.querySelectorAll('[role=tab]');
  const panel = tab => document.getElementById(tab.getAttribute('aria-controls'));
  panel(list).querySelector('button').click();
  list.focus();
  list.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await t.waitFor(() => assert.equal(log.getAttribute('aria-selected'), 'true'));
  assert.equal(document.activeElement, log);
  const style = tab => document.defaultView.getComputedStyle(tab);
  assert.ok(style(log).outline, 'Keyboard focus is visible');
  assert.notEqual(style(log).boxShadow, style(list).boxShadow, 'The active tab also has a shape cue');
  assert.equal(panel(list).hidden, true);
  assert.equal(panel(log).hidden, false);
  assert.match(panel(log).textContent, /完毕/);
  list.click();
  assert.equal(panel(list).querySelector('button').getAttribute('aria-pressed'), 'true');
});

test('the same records can be selected from a table or list and open only web links', async t => {
  const { client, records } = await builds(t);
  records[0].url = 'javascript:alert(1)';
  records[1].url = 'https://example.com/build/43';
  const linked = [...fields, { label: '链接', path: '/url', type: 'link' }];
  const preset = { type: 'stack', children: [
    { type: 'table', fields: linked },
    workbench.preset,
    { type: 'detail', fields: linked },
  ] };
  const { document } = await openWorkbenchPage(t, await save(client, preset));
  const [main, release] = document.querySelectorAll('tbody tr');
  assert.match(main.textContent, /main/);
  assert.equal(main.querySelector('a'), null);
  assert.equal(release.querySelector('a').href, records[1].url);
  const marker = node => document.defaultView.getComputedStyle(node).boxShadow;
  const [first, second] = document.querySelectorAll('section button');
  release.querySelector('input').click();
  assert.equal(document.querySelector('dd a').href, records[1].url);
  assert.match(document.querySelector('section button[aria-pressed=true]').textContent, /release/);
  assert.ok(marker(second));
  assert.equal(marker(release.cells[0]), marker(second), 'Both views mark the same record');
  first.click();
  assert.equal(main.querySelector('input').checked, true);
  assert.equal(release.querySelector('input').checked, false);
  assert.equal(marker(main.cells[0]), marker(first));
  assert.notEqual(marker(main.cells[0]), marker(release.cells[0]));
  assert.equal(document.querySelector('dd a'), null);
  records.length = 0;
  const empty = await openWorkbenchPage(t, document.location.href);
  assert.match(empty.document.querySelector('table').textContent, /暂无记录/);
  assert.equal(empty.document.querySelector('section button'), null);
});

test('preview and save locate invalid components and references without replacing the working layout', async t => {
  const { client } = await builds(t);
  await save(client, split);
  const unknownPath = { type: 'status', path: '/missing' };
  for (const [change, diagnostic] of [
    [{ preset: { type: 'split', children: [workbench.preset] } }, /children/],
    [{ preset: { type: 'row', children: [{ type: 'unknown' }] } }, /children.*type/],
    [{ preset: { type: 'text', value: 'hi', path: '/branch' } }, /value.*path/],
    [{ preset: { type: 'tabs', tabs: [{ label: '列表', content: workbench.preset }, { label: '状态', content: unknownPath }] } }, /\/missing/],
    [{ preset: { type: 'table', fields: [{ label: '提交', path: '/commit' }] } }, /\/commit/],
    [{ preset: { type: 'detail', fields } }, /list.*table/],
    [{ columns: fields }, /preset.*columns/],
    [{ custom: { html: '<p>hi</p>', js: 'void 0' } }, /preset.*custom/],
  ]) {
    await assertInvalidWorkbench(client, { ...workbench, ...change }, diagnostic);
  }
  const saved = await call(client, 'get_workbench', { id: workbench.id });
  assert.deepEqual(saved.structuredContent.workbench.preset, split);
});

test('preview and save report syntax errors in nested custom components', async t => {
  const { client } = await builds(t);
  for (const [field, code] of [['html', '<p></p>\n<button>'], ['css', 'p {}\na {'], ['js', 'void 0;\nlet = ;']]) {
    const preset = { type: 'tabs', tabs: [
      { label: '记录', content: workbench.preset }, { label: '备注', content: { ...output, [field]: code } },
    ] };
    await assertInvalidWorkbench(client, { ...workbench, preset }, new RegExp('custom\\.' + field + ':2'));
  }
});

test('full and companion views can wrap a split layout and override the accent locally', async t => {
  const { client } = await builds(t);
  const { preset, ...base } = workbench;
  const customView = {
    html: `<div class="bench-split">
      <div class="bench-row"><span class="bench-status" role="status">发布</span></div>
      <dl class="bench-detail"><dt>版本</dt><dd>${'release-'.repeat(40)}</dd></dl>
    </div>`,
    css: ':root { --accent: #715248; }',
    js: 'void 0',
  };
  for (const columns of [undefined, fields]) {
    const saved = await call(client, 'save_workbench', { workbench: { ...base, columns, custom: customView } });
    const { document, custom } = await openWorkbenchPage(t, saved.structuredContent.url);
    await t.waitFor(() => assert.ok(custom.querySelector('dl')));
    const style = selector => custom.defaultView.getComputedStyle(custom.querySelector(selector));
    assert.equal(style('div').flexWrap, 'wrap');
    assert.equal(style('.bench-row').display, 'flex');
    assert.equal(style('dl').display, 'grid');
    assert.equal(style('[role=status]').display, 'inline-block');
    assert.equal(style('html').getPropertyValue('--accent'), '#715248');
    assert.notEqual(document.defaultView.getComputedStyle(document.documentElement).getPropertyValue('--accent'), '#715248');
  }
});

test('a host can discover the preset guide and request one ready-to-use definition', async t => {
  const { client } = await startRunner(t);
  assert.match(client.getInstructions(), /preset/);
  const { tools } = await client.listTools();
  const guide = tools.find(tool => tool.name === 'get_workbench_design');
  const { design } = (await call(client, guide.name, { section: 'design' })).structuredContent;
  for (const section of ['searchPreset', 'buildPreset', 'trendPreset', 'issuePreset', 'markdownPreset']) {
    assert.ok(design.includes(section), 'The guide should explain ' + section);
    assert.ok(guide.description.includes(section));
    const result = await call(client, guide.name, { section });
    assert.deepEqual(Object.keys(result.structuredContent), [section]);
    assert.ok(result.structuredContent[section].preset);
  }
});

test('a custom picker can supply the current query record to a preset detail', async t => {
  const { client } = await builds(t);
  const picker = {
    type: 'custom', html: '<div class="bench-list"><button>发布分支</button></div>',
    js: `document.querySelector('button').onclick = () => bench.select('43');`,
  };
  const preset = { type: 'row', children: [picker, { type: 'detail', fields }] };
  const { document, custom } = await openWorkbenchPage(t, await save(client, preset));
  await t.waitFor(() => assert.ok(custom.querySelector('button')));
  const list = custom.defaultView.getComputedStyle(custom.querySelector('div'));
  assert.doesNotMatch(list.maxHeight, /vh/, 'An auto-sized frame must not shrink its list to a fraction of itself');
  custom.querySelector('button').click();
  await t.waitFor(() => assert.match(document.querySelector('.bench-detail').textContent, /release.*失败/));
});

test('native and custom fields share form defaults and a denser component stays local', async t => {
  const { client } = await builds(t);
  const customForm = { ...output, html: `<div class="bench-form">
    <label>版本<select><option>v1</option></select></label>
    <label><input type="checkbox">包含预发布版</label>
  </div>` };
  const preset = { type: 'grid', children: [
    { type: 'form', children: [
      { type: 'select', label: '版本', id: 'version', options: [{ label: 'v1', value: 1 }] },
    ] },
    customForm,
    { ...customForm, css: 'select { font-size: 12px; }' },
  ] };
  const { document, customs: [standard, dense] } = await openWorkbenchPage(t, await save(client, preset));
  await t.waitFor(() => assert.ok(dense.querySelector('select')));
  const style = (doc, selector) => doc.defaultView.getComputedStyle(doc.querySelector(selector));
  assert.equal(style(standard, 'label').display, style(document, 'fieldset label').display);
  assert.equal(style(standard, 'select').width, '100%');
  assert.notEqual(style(standard, 'input').width, '100%', 'Checkboxes leave space for their label');
  assert.equal(style(dense, 'select').fontSize, '12px');
  assert.equal(style(standard, 'select').fontSize, style(document, 'fieldset select').fontSize);
  assert.notEqual(style(document, 'fieldset select').fontSize, '12px');
});
