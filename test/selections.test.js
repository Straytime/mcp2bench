import assert from 'node:assert/strict';
import test from 'node:test';
import { call, copySelection, readSelection, startRunner, startSource, stop } from './helpers.js';
import { openWorkbenchPage } from './workbench-page.js';

async function openBuilds(t, changes = {}, search = '') {
  const records = [
    { id: 42, branch: 'main', seconds: 120, url: 'https://example.test/42' },
    { id: 43, branch: 'release', seconds: 60, url: 'https://example.test/43' },
  ];
  const url = await startSource(t, mcp => {
    mcp.registerTool('list_builds', { annotations: { readOnlyHint: true } }, () => ({
      content: [{ type: 'text', text: JSON.stringify(records) }],
    }));
  });
  const runner = await startRunner(t, { sources: { ci: { url } } });
  const { client } = runner;
  const { example } = (await call(client, 'get_workbench_design')).structuredContent;
  const workbench = { ...example, custom: undefined, ...changes };
  const saved = await call(client, 'save_workbench', { workbench });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  const page = await openWorkbenchPage(t, saved.structuredContent.url + search);
  const { document } = page;
  const find = selector => document.querySelector(selector);
  const copy = find('#ask [type=submit]');
  return { ...runner, ...page, records, find, copy, copySelection: () => copySelection(t, document, client) };
}

test('annotation replaces the preview without following links or opening controls and Esc restores browsing', async t => {
  const columns = [{ label: '构建页', path: '/url', type: 'link' }];
  const { document, find, copy, copySelection } = await openBuilds(t, { rowKey: undefined, columns }, '?branch=release');
  const { MouseEvent, KeyboardEvent, Event } = document.defaultView;
  const select = find('select');
  const link = find('tbody a');
  const pick = find('#annotate');
  const action = (target, name) => target.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true }));
  const content = find('#workbench-content');
  content.setPointerCapture = () => {};

  pick.click();
  find('tbody button').click();
  assert.equal(find('[data-annotation-selected]'), find('tbody tr'));
  assert.match(find('#selection').value, /整行.*原表第 2 行/);
  const row = await (await copySelection()).read();
  assert.deepEqual(row.structuredContent.cells, [
    { label: '构建页', path: '/url', value: 'https://example.test/43' },
  ]);
  assert.equal(row.structuredContent.rowPosition, 2);
  assert.equal(row.structuredContent.rowKey, undefined);

  find('th').click();
  assert.match(find('#selection').value, /表头.*构建页/);
  assert.equal(find('tbody [data-annotation-selected]'), null);
  assert.equal(action(select, 'pointerdown'), false);
  action(content, 'pointerup');
  action(content, 'click');
  assert.match(find('#selection').value, /筛选.*分支.*release/);
  find('#clear-selection').click();
  assert.equal(copy.disabled, true);
  assert.equal(pick.getAttribute('aria-pressed'), 'true');
  assert.equal(action(link, 'auxclick'), false);
  assert.equal(action(link, 'click'), false);
  assert.match(find('#selection').value, /链接.*构建页/);
  const note = find('#question');
  note.value = '  还需要多久？  ';
  note.dispatchEvent(new Event('input'));
  const { clipboard, read } = await copySelection();
  assert.ok(clipboard.endsWith(note.value));
  const { structuredContent } = await read();
  assert.equal(structuredContent.type, 'link');
  assert.equal(structuredContent.rowPosition, 2);
  assert.equal(structuredContent.url, 'https://example.test/43');

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(pick.getAttribute('aria-pressed'), 'false');
  assert.equal(action(select, 'pointerdown'), true);
  assert.equal(find('[data-annotation-hover]'), null);
  find('#clear-selection').click();
  assert.equal(note.value, '  还需要多久？  ');
  assert.equal(find('[data-annotation-selected]'), null);
});

test('an unsubmitted filter changes the visible control but not the filters applied to the table', async t => {
  const { document, find, copySelection } = await openBuilds(t, {}, '?branch=main');
  const filter = find('select');
  filter.value = 'release';
  filter.dispatchEvent(new document.defaultView.Event('change'));
  find('#annotate').click();
  find('tbody td').click();
  const cell = await (await copySelection()).read();
  assert.equal(cell.structuredContent.value, 'main');
  assert.deepEqual(cell.structuredContent.filters, { branch: 'main' });

  filter.click();
  const control = await (await copySelection()).read();
  assert.equal(control.structuredContent.value, 'release');
  assert.deepEqual(control.structuredContent.filters, { branch: 'main' });
});

test('submitting a table filter fetches current records and lets users annotate the new results', async t => {
  const { document, find, records, copySelection } = await openBuilds(t);
  records[1] = { id: 44, branch: 'release', seconds: 73 };
  find('select').value = 'release';
  find('.filters button').click();
  await t.waitFor(() => assert.equal(find('tbody td:nth-child(2)').textContent, '73'));
  assert.equal(find('#ask').hidden, true);
  find('#annotate').click();
  find('tbody td:nth-child(2)').click();
  assert.match(find('#selection').value, /用时.*73.*44/);
  const { structuredContent } = await (await copySelection()).read();
  assert.equal(structuredContent.rowKey, '44');
  assert.deepEqual(structuredContent.filters, { branch: 'release' });
  assert.equal(document.location.search, '?branch=release');
});

test('click and Enter annotate the filter and clear buttons without applying them', async t => {
  for (const label of ['筛选', '取消选择']) {
    const custom = label === '取消选择' ? { html: '<p>图表</p>', js: 'void 0' } : undefined;
    const { document, find, copySelection } = await openBuilds(t, { custom });
    if (custom) find('tbody input').click();
    else find('select').value = 'release';
    const button = find('.filters button');
    find('#annotate').click();
    for (const key of [false, true]) {
      find('tbody td:nth-child(2)').click();
      if (key) {
        button.focus();
        button.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      } else button.click();
      assert.ok(find('#selection').value.includes(label), find('#selection').value);
    }
    const { structuredContent } = await (await copySelection()).read();
    assert.equal(structuredContent.component, 'button');
    assert.equal(structuredContent.value, label);
    if (custom) assert.ok(find('tbody input').checked);
    assert.equal(document.location.search, '');
  }
});

test('arrow keys annotate other rows in a mixed table without changing its selected record', async t => {
  const custom = { html: '<p>图表</p>', js: 'void 0' };
  const { document, find, copySelection } = await openBuilds(t, { custom });
  const [first, second] = document.querySelectorAll('tbody input');
  first.click();
  find('#annotate').click();
  first.focus();
  const press = key => document.activeElement.dispatchEvent(
    new document.defaultView.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  );
  assert.equal(press('ArrowDown'), false);
  assert.equal(document.activeElement, second);
  assert.match(find('#selection').value, /整行.*43/);
  const { read } = await copySelection();
  assert.equal((await read()).structuredContent.rowKey, '43');
  assert.equal(first.checked, true);
  assert.equal(press('ArrowUp'), false);
  assert.equal(document.activeElement, first);
  assert.match(find('#selection').value, /整行.*42/);
});

test('custom views keep the annotated record and filters when the live selection changes', async t => {
  for (const full of [false, true]) {
    const custom = { html: '<button>选中首行</button>', js: `document.querySelector('button').onclick = () => bench.select('42')` };
    const { find, document, records, custom: chart, copySelection } = await openBuilds(t, {
      custom, ...(full && { columns: undefined }),
    }, '?branch=main');
    await t.waitFor(() => assert.ok(chart.querySelector('button')));
    chart.querySelector('button').click();
    await t.waitFor(() => assert.equal(find('#clear').hidden, false));
    find('#annotate').click();
    if (!full) {
      find('tbody input').click();
      assert.match(find('#selection').value, /整行.*42/);
    }
    find('#custom').click();
    assert.match(find('#selection').value, /自定义视图.*42/);
    find('#cancel-annotation').click();
    find('select').value = 'release';
    find('select').dispatchEvent(new document.defaultView.Event('change'));
    chart.defaultView.bench.select('43');
    await t.waitFor(() => assert.equal(find('#clear').hidden, false));
    assert.equal(find('[data-annotation-selected]'), null);
    assert.match(find('#selection').value, /42.*main/);
    const snapshot = await (await copySelection()).read();
    assert.deepEqual(snapshot.structuredContent, {
      workbench: 'build-duration', type: 'custom', source: 'ci', rowKey: '42', record: records[0], filters: { branch: 'main' },
    });
  }
});

test('copying a custom view excerpt shares the selected text and its original visible source through MCP', async t => {
  const custom = {
    html: '<p>开头  保留 &lt;文本&gt;\n和空格  结尾</p><button>引用</button><button id="next">下一篇</button>',
    js: `const source = { title: '构建指南', url: 'https://example.test/42', query: '耗时', private: 'omit' };
      document.querySelector('button').onclick = () => bench.quote(getSelection().toString(), source);
      document.querySelector('#next').onclick = () => {
        source.title = '发布指南';
        source.url = 'https://example.test/43';
        source.query = '发布';
        document.querySelector('p').textContent = '新版发布须知';
      };`,
  };
  const { custom: view, find, copySelection } = await openBuilds(t, { custom });
  await t.waitFor(() => assert.ok(view.querySelector('p')));
  const node = view.querySelector('p').firstChild;
  view.getSelection().setBaseAndExtent(node, 2, node, node.length - 2);
  view.querySelector('button').click();
  await t.waitFor(() => assert.match(find('#selection').value, /构建指南/));
  view.querySelector('#next').click();
  const preview = find('#selection').value;
  const text = '  保留 <文本>\n和空格  ';
  for (const value of [text, '构建指南', 'https://example.test/42', '耗时']) assert.ok(preview.includes(value), preview);
  assert.doesNotMatch(preview, /发布|omit/);
  const { clipboard, read } = await copySelection();
  assert.doesNotMatch(clipboard, /构建指南|保留/);
  assert.deepEqual((await read()).structuredContent, {
    workbench: 'build-duration', type: 'quote', text, title: '构建指南', url: 'https://example.test/42', query: '耗时',
  });
});

test('empty selections leave the draft intact, and replacing or clearing an excerpt keeps the question', async t => {
  const custom = {
    html: '<p>甲 乙</p><button>引用</button>',
    js: "document.querySelector('button').onclick = () => bench.quote(getSelection().toString())",
  };
  const { document, custom: view, find, copy } = await openBuilds(t, { custom });
  await t.waitFor(() => assert.ok(view.querySelector('p')));
  const quote = index => {
    const node = view.querySelector('p').firstChild;
    view.getSelection().setBaseAndExtent(node, index, node, index + 1);
    view.querySelector('button').click();
  };
  const preview = find('#selection');
  quote(1);
  await t.waitFor(() => assert.match(find('#ask-status').textContent, /选中/));
  assert.equal(find('#ask-status').closest('[hidden]'), null);
  assert.equal(preview.value, '');
  assert.equal(copy.disabled, true);

  quote(0);
  await t.waitFor(() => assert.match(preview.value, /甲/));
  const question = find('#question');
  question.value = '怎么理解？';
  question.dispatchEvent(new document.defaultView.Event('input'));
  quote(2);
  await t.waitFor(() => assert.match(preview.value, /乙/));
  assert.doesNotMatch(preview.value, /甲/);
  view.getSelection().removeAllRanges();
  view.querySelector('button').click();
  await t.waitFor(() => assert.match(find('#ask-status').textContent, /选中/));
  assert.match(preview.value, /乙/);
  find('#clear-selection').click();
  assert.equal(preview.value, '');
  assert.equal(question.value, '怎么理解？');
});

const components = { type: 'stack', children: [
  { type: 'table', fields: [{ label: '分支', path: '/branch' }] },
  { type: 'custom', label: '构建耗时', html: '<button aria-label="main 分支 · 120 秒"><span>120</span></button>',
    js: "document.querySelector('button').onclick = event => event.currentTarget.textContent = '已筛选'" },
] };

test('pointing at an isolated component captures the inner button and leaves it usable on exit', async t => {
  const { document, find, custom, copySelection } = await openBuilds(t, { columns: undefined, preset: components }, '?branch=main');
  await t.waitFor(() => assert.ok(custom.querySelector('button')));
  const frame = find('iframe');
  const { DOMRect, MouseEvent } = document.defaultView;
  frame.getBoundingClientRect = () => new DOMRect(90, 30, 150, 100);
  custom.elementFromPoint = (x, y) => x === 12 && y === 5 ? custom.querySelector('span') : null;
  find('#annotate').click();
  frame.parentElement.click();
  await t.waitFor(() => assert.equal(find('#annotation-hint').getAttribute('role'), 'alert'));
  frame.parentElement.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 102, clientY: 35 }));
  await t.waitFor(() => assert.match(find('#selection').value, /构建耗时.*main 分支 · 120 秒/));
  assert.equal(find('#annotation-hint').getAttribute('role'), 'status');
  assert.equal(custom.querySelector('button').textContent, '120');
  find('#cancel-annotation').click();
  custom.querySelector('button').click();
  assert.equal(custom.querySelector('button').textContent, '已筛选');
  const { read } = await copySelection();
  assert.deepEqual((await read()).structuredContent, {
    workbench: 'build-duration', type: 'component', component: 'custom',
    label: '构建耗时', value: 'main 分支 · 120 秒', filters: { branch: 'main' },
  });
});

test('Esc cancels a component point before its reply and leaves the original draft ready to copy', async t => {
  const { document, find, custom, copySelection } = await openBuilds(t, { columns: undefined, preset: components });
  await t.waitFor(() => assert.ok(custom.querySelector('button')));
  const inspected = Promise.withResolvers();
  custom.elementFromPoint = () => {
    inspected.resolve();
    return custom.querySelector('button');
  };
  find('#annotate').click();
  find('tbody tr').click();
  find('#question').value = '保留原稿';
  find('iframe').parentElement.click();
  document.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(document.activeElement, find('#annotate'));
  await inspected.promise;
  const { clipboard, read } = await copySelection();
  assert.ok(clipboard.endsWith('保留原稿'));
  assert.equal((await read()).structuredContent.component, 'table');
  assert.match(find('#selection').value, /main/);
  assert.doesNotMatch(find('#selection').value, /120 秒/);
});

test('pointing at a paragraph retains the text inside a labelled article', async t => {
  const preset = { type: 'custom', html: '<article aria-label="结果"><p>错误 #36</p></article>', js: 'void 0' };
  const { find, custom, copySelection } = await openBuilds(t, { columns: undefined, preset });
  await t.waitFor(() => assert.ok(custom.querySelector('p')));
  custom.elementFromPoint = () => custom.querySelector('p');
  find('#annotate').click();
  find('iframe').parentElement.click();
  await t.waitFor(() => assert.ok(find('#selection').value));
  const { read } = await copySelection();
  assert.equal((await read()).structuredContent.value, '错误 #36');
});

test('pointing at a checkbox shares its checked state', async t => {
  const preset = { type: 'custom', html: '<input type="checkbox" aria-label="允许重试">', js: 'void 0' };
  const { find, custom, copySelection } = await openBuilds(t, { columns: undefined, preset });
  await t.waitFor(() => assert.ok(custom.querySelector('input')));
  const input = custom.querySelector('input');
  custom.elementFromPoint = () => input;
  find('#annotate').click();
  for (const [checked, state] of [[false, '未选中'], [true, '已选中']]) {
    input.checked = checked;
    find('iframe').parentElement.click();
    await t.waitFor(() => assert.ok(find('#selection').value));
    const { read } = await copySelection();
    assert.equal((await read()).structuredContent.value, '允许重试 · ' + state);
    find('#clear-selection').click();
  }
});

test('an isolated component field shares its current value at the moment it is pointed at', async t => {
  const preset = { type: 'custom', label: '备注', html: '<input aria-label="构建说明">', js: 'void 0' };
  const { find, custom, copySelection } = await openBuilds(t, { columns: undefined, preset });
  await t.waitFor(() => assert.ok(custom.querySelector('input')));
  const input = custom.querySelector('input');
  input.value = '正在修复';
  custom.elementFromPoint = () => input;
  find('#annotate').click();
  find('iframe').parentElement.click();
  await t.waitFor(() => assert.match(find('#selection').value, /构建说明.*正在修复/));
  find('#cancel-annotation').click();
  input.value = '已修复';
  const { read } = await copySelection();
  assert.equal((await read()).structuredContent.value, '构建说明 · 正在修复');
});

test('points distinguish unnamed components and repeated labels by position', async t => {
  const children = [undefined, '结果', '结果'].map(label => ({ type: 'custom', label, html: '<p>完成</p>', js: 'void 0' }));
  const { document, customs, find, copySelection } = await openBuilds(t, {
    columns: undefined, preset: { type: 'stack', children },
  });
  const frames = document.querySelectorAll('iframe');
  find('#annotate').click();
  for (const [index, view] of customs.entries()) {
    await t.waitFor(() => assert.ok(view.querySelector('p')));
    view.elementFromPoint = () => view.querySelector('p');
    frames[index].parentElement.click();
    await t.waitFor(() => assert.ok(find('#selection').value));
    const { read } = await copySelection();
    assert.equal((await read()).structuredContent.label, ['自定义组件 1', '结果 2', '结果 3'][index]);
    find('#clear-selection').click();
  }
});

test('an isolated component excerpt keeps its original words and title when copied with a note', async t => {
  const preview = { type: 'custom', label: '说明预览', html: '<p>开头  缺少 &lt;文件&gt;\n请重试  结尾</p>', js: 'void 0' };
  const preset = { type: 'stack', children: [...components.children, preview] };
  const { document, customs: [, view], find, copySelection } = await openBuilds(t, { columns: undefined, preset });
  await t.waitFor(() => assert.ok(view.querySelector('p')));
  document.querySelectorAll('iframe')[1].focus();
  const node = view.querySelector('p').firstChild;
  view.getSelection().setBaseAndExtent(node, 2, node, node.length - 2);
  find('#annotate-quote').click();
  const text = '  缺少 <文件>\n请重试  ';
  await t.waitFor(() => assert.ok(find('#selection').value.includes(text)));
  node.textContent = '已更正';
  find('#question').value = '如何解决？';
  const { clipboard, read } = await copySelection();
  assert.ok(clipboard.endsWith('如何解决？'));
  assert.deepEqual((await read()).structuredContent, {
    workbench: 'build-duration', type: 'quote', title: '说明预览', text,
  });
});

function drag(document, start, end) {
  const window = document.defaultView;
  const content = document.querySelector('#workbench-content');
  content.getBoundingClientRect = () => new window.DOMRect(10, 20, 240, 180);
  content.setPointerCapture = () => {};
  for (const [name, target, [clientX, clientY]] of [
    ['pointerdown', document.querySelector('tbody td'), start], ['pointermove', content, end], ['pointerup', content, end],
    ['click', content, end], // Pointer capture retargets the click as well as pointerup.
  ]) {
    const event = new window.MouseEvent(name, { bubbles: true, cancelable: true, clientX, clientY });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    target.dispatchEvent(event);
  }
}

function simulateCanvas(window, host) {
  // JSDOM has no layout or rasterizer. Exercise MCP delivery using a PNG from its browser boundary.
  window.MessageChannel = class extends MessageChannel {
    constructor() {
      super();
      this.port1.addEventListener('message', () => this.port1.close(), { once: true });
    }
  };
  window.CSSStyleDeclaration.prototype[Symbol.iterator] = Array.prototype[Symbol.iterator];
  window.CSS = { supports: () => false };
  window.Range.prototype.getBoundingClientRect = () => new window.DOMRect();
  window.Range.prototype.getClientRects = () => [];
  Object.defineProperty(window.HTMLIFrameElement.prototype, 'contentDocument', { get: () => null });
  window.HTMLImageElement.prototype.decode = async function () {
    const svg = decodeURIComponent(this.src.split(',')[1]);
    host.render?.(svg);
    const [, width, height] = svg.match(/<svg[^>]*width="(\d+)"[^>]*height="(\d+)"/);
    Object.defineProperties(this, { naturalWidth: { value: Number(width) }, naturalHeight: { value: Number(height) } });
  };
  window.HTMLCanvasElement.prototype.getContext = () => ({
    drawImage(image, x, y) {
      if (image instanceof MessagePort) host.frameAt = [x, y];
    },
    fillRect() {}, save() {}, restore() {}, setTransform() {},
  });
  window.HTMLCanvasElement.prototype.toDataURL = function () {
    host.cropSize = [this.width, this.height];
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l7cAAAAASUVORK5CYII=';
  };
}

test('a tap and a drag use the same annotation mode even when the workbench captures the pointer', async t => {
  const { document, find, copySelection } = await openBuilds(t);
  let rendered;
  const canvas = { render(text) { rendered = text; } };
  simulateCanvas(document.defaultView, canvas);
  find('header [aria-pressed]').click();
  drag(document, [50, 40], [51, 41]);
  assert.match(find('#selection').value, /单元格.*main/);
  assert.equal((await (await copySelection()).read()).structuredContent.value, 'main');
  drag(document, [50, 40], [90, 75]);
  await t.waitFor(() => assert.equal(find('#crop-preview').hidden, false));
  assert.equal(document.activeElement, find('#question'));
  assert.deepEqual(canvas.cropSize, [40, 35]);
  assert.match(rendered, /main/);
  assert.doesNotMatch(rendered, /整行/);
  assert.equal((await (await copySelection()).read()).content[0].type, 'image');
});

test('a reverse drag stops below the sticky annotation controls and shares the exact preview PNG through MCP', async t => {
  const { document, find, copySelection } = await openBuilds(t);
  const canvas = {};
  simulateCanvas(document.defaultView, canvas);
  const preview = find('#crop-preview');
  find('#annotate').click();
  find('#annotation-controls').getBoundingClientRect = () => new document.defaultView.DOMRect(0, 0, 250, 28);
  drag(document, [70, 64], [-5, 4]);
  await t.waitFor(() => assert.ok(preview.src, find('#annotation-hint').textContent));
  assert.equal(preview.hidden, false);
  assert.deepEqual(canvas.cropSize, [60, 36]);
  const { clipboard, read } = await copySelection();
  assert.doesNotMatch(clipboard, /iVBOR|base64|image\/png/);
  assert.deepEqual((await read()).content, [{ type: 'image', mimeType: 'image/png', data: preview.src.split(',')[1] }]);
  find('#clear-selection').click();
  assert.equal(preview.hidden, true);
  assert.equal(preview.hasAttribute('src'), false);
});

test('a crop spanning the table and an isolated component shares just the selected rectangle', async t => {
  const { document, find, custom, copySelection } = await openBuilds(t, { columns: undefined, preset: components });
  await t.waitFor(() => assert.ok(custom.querySelector('button')));
  const window = document.defaultView;
  const canvas = {};
  simulateCanvas(window, canvas);
  simulateCanvas(custom.defaultView, {});
  // Node has no ImageBitmap. MessagePort is likewise transferable and closable.
  custom.defaultView.createImageBitmap = async () => new MessageChannel().port1;
  find('iframe').getBoundingClientRect = () => new window.DOMRect(90.125, 30.25 - window.scrollY, 150, 100);
  find('#annotate').click();
  drag(document, [50, 35], [145, 80]);
  window.scrollY = 32; // Chrome can move the viewport as it renders the preview.
  const preview = find('#crop-preview');
  await t.waitFor(() => assert.ok(preview.src, find('#annotation-hint').textContent));
  assert.deepEqual(canvas, { cropSize: [95, 45], frameAt: [40, -5] });
  const { read } = await copySelection();
  assert.deepEqual((await read()).content, [{ type: 'image', mimeType: 'image/png', data: preview.src.split(',')[1] }]);
});

test('a failed isolated component capture preserves the previous selection and note', async t => {
  const { document, find, custom, copySelection } = await openBuilds(t, { columns: undefined, preset: components });
  await t.waitFor(() => assert.ok(custom.querySelector('button')));
  const window = document.defaultView;
  simulateCanvas(window, {});
  simulateCanvas(custom.defaultView, {});
  find('iframe').getBoundingClientRect = () => new window.DOMRect(90, 30, 150, 100);
  find('#annotate').click();
  find('tbody tr').click();
  find('#question').value = '原问题';
  drag(document, [50, 35], [95, 80]);
  await t.waitFor(() => assert.equal(find('#annotation-hint').getAttribute('role'), 'alert'));
  assert.match(find('#annotation-hint').textContent, /保留/);
  assert.equal(find('#crop-preview').hidden, true);
  const { clipboard, read } = await copySelection();
  assert.ok(clipboard.endsWith('原问题'));
  assert.equal((await read()).structuredContent.component, 'table');
});

test('a crop touching an isolated view asks for point selection instead of sharing missing pixels', async t => {
  const custom = { html: '<p>图表</p>', js: 'void 0' };
  const { document, find, copy, copySelection, custom: chart } = await openBuilds(t, { custom });
  await t.waitFor(() => assert.ok(chart.querySelector('p')));
  find('#custom').getBoundingClientRect = () => new document.defaultView.DOMRect(90, 30, 150, 100);
  find('#annotate').click();
  drag(document, [50, 35], [95, 80]);
  assert.match(find('#annotation-hint').textContent, /自定义视图.*点选/);
  assert.equal(find('#annotation-hint').getAttribute('role'), 'alert');
  assert.equal(copy.disabled, true);
  assert.equal(find('#crop-preview').hidden, true);
  find('#custom').click();
  assert.equal(find('#annotation-hint').getAttribute('role'), 'status');
  assert.equal(copy.disabled, false);

  find('#question').value = '图中哪条记录最慢？';
  find('#question').dispatchEvent(new document.defaultView.Event('input'));
  drag(document, [50, 35], [95, 80]);
  assert.match(find('#selection').value, /自定义视图/);
  assert.match(find('#annotation-hint').textContent, /保留/);
  const { clipboard, read } = await copySelection();
  assert.ok(clipboard.endsWith('图中哪条记录最慢？'));
  assert.equal((await read()).structuredContent.type, 'custom');
});

test('selection references work for ten minutes on the original runner only', async t => {
  const { find, copy, document, client, dataDir } = await openBuilds(t);
  const fresh = await startRunner(t, { dataDir });
  find('#annotate').click();
  find('tbody td').click();
  const { promise, resolve } = Promise.withResolvers();
  document.defaultView.navigator.clipboard = { async writeText(text) { resolve(text); } };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  copy.click();
  const clipboard = await promise;
  const read = host => readSelection(host, clipboard);
  const missing = await read(fresh.client);
  assert.equal(missing.isError, true);
  t.mock.timers.tick(599_999);
  assert.equal((await read(client)).structuredContent.value, 'main');
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  const expired = await read(client);
  assert.equal(expired.isError, true);
  assert.match(expired.content[0].text, /expired|no longer available/i);
  assert.equal(missing.content[0].text, expired.content[0].text);
});

test('a stopped runner keeps the selection and note for retry without copying an incomplete question', async t => {
  const { server, client, dataDir, find, copy, document } = await openBuilds(t);
  const port = server.address().port;
  const question = find('#question');
  find('#ask-agent').click();
  question.value = '为什么？';
  question.dispatchEvent(new document.defaultView.Event('input'));
  find('#annotate').click();
  find('tbody td').click();
  const original = find('#selection').value;
  let clipboard;
  document.defaultView.navigator.clipboard = { async writeText(message) { clipboard = message; } };
  await client.close();
  await stop(server);
  copy.click();
  assert.equal(find('#clear-selection').disabled, true);
  await t.waitFor(() => assert.match(find('#ask-status').textContent, /选区.*已保留/));
  assert.equal(clipboard, undefined);
  assert.equal(find('#selection').value, original);
  assert.equal(question.value, '为什么？');
  const restarted = await startRunner(t, { dataDir, port });
  copy.click();
  await t.waitFor(() => assert.ok(clipboard?.endsWith('为什么？')));
  const result = await readSelection(restarted.client, clipboard);
  assert.equal(result.structuredContent.value, 'main');
});

test('pointing at a filtered cell previews the value and shares its snapshot through the clipboard and read-only MCP', async t => {
  const { client, records, document, find, copySelection } = await openBuilds(t, {}, '?branch=release');
  const cell = find('tbody td:nth-child(2)');
  find('#annotate').click();
  cell.dispatchEvent(new document.defaultView.MouseEvent('pointerover', { bubbles: true }));
  assert.equal(find('[data-annotation-hover]'), cell);
  cell.click();
  assert.equal(find('[data-annotation-selected]'), cell);
  assert.match(find('#selection').value, /单元格.*用时.*60.*43/);
  const { clipboard, read } = await copySelection();
  assert.match(clipboard, /工作台：build-duration/);
  assert.doesNotMatch(clipboard, /release|seconds/);
  const { tools } = await client.listTools();
  assert.equal(tools.find(tool => tool.name === 'read_workbench_selection').annotations.readOnlyHint, true);
  records[1].seconds = 99;
  const result = await read();
  assert.deepEqual(result.structuredContent, {
    workbench: 'build-duration', type: 'cell', filters: { branch: 'release' },
    source: 'ci', rowKey: '43', column: { label: '用时（秒）', path: '/seconds' }, value: '60',
  });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
});
