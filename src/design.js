import { readFile } from 'node:fs/promises';
import { callExample } from './call-example.js';
import { buildPreset, issuePreset, markdownPreset } from './github-presets.js';
import { trendPreset } from './trend-preset.js';
import { searchPreset } from './search-preset.js';
import { searchExample } from './search-example.js';

export const css = await readFile(new URL('./workbench.css', import.meta.url), 'utf8');
const design = await readFile(new URL('../DESIGN.md', import.meta.url), 'utf8');

const example = {
  id: 'build-duration', title: '构建耗时',
  query: { source: 'ci', tool: 'list_builds' },
  rowKey: '/id',
  columns: [{ label: '分支', path: '/branch' }, { label: '用时（秒）', path: '/seconds' }],
  filters: [{ id: 'branch', label: '分支', path: '/branch' }],
  custom: {
    html: '<h2>用时对比</h2><div class="bench-list" id="chart"></div>',
    css: 'progress { width: 100%; }',
    js: `const chart = document.querySelector('#chart');
bench.subscribe(({ rows, selectedKey }) => {
  if (!rows.length || chart.childElementCount !== rows.length) chart.textContent = rows.length ? '' : '暂无记录。请选择「全部」分支，或稍后刷新。';
  const max = Math.max(1, ...rows.map(row => row.record.seconds));
  for (const [index, { key, record }] of rows.entries()) {
    const item = chart.children[index] ?? chart.appendChild(document.createElement('button'));
    const selected = key === selectedKey;
    item.textContent = record.branch + ' · ' + record.seconds + ' 秒' + (selected ? ' · 已选中' : '');
    item.setAttribute('aria-pressed', selected);
    item.onclick = () => bench.select(selected ? null : key);
    const bar = document.createElement('progress');
    bar.max = max;
    bar.value = record.seconds;
    item.append(bar);
  }
});`,
  },
};

const actionExample = {
  ...example,
  id: 'build-notes', title: '构建备注',
  actions: [{
    id: 'add-note', label: '添加备注', source: 'ci', tool: 'add_note',
    args: { project: 'release' }, rowArgs: { build: '/id' }, inputArgs: ['note'],
    feedback: [{ when: { path: '/saved', equals: true }, message: '备注已保存' }],
  }],
  custom: {
    ...example.custom,
    html: example.custom.html + `<div class="bench-form">
  <label>备注（必填）<textarea required></textarea></label>
  <button class="primary" disabled>核对备注</button>
</div>`,
    js: example.custom.js + `
const note = document.querySelector('textarea');
const review = document.querySelector('.primary');
bench.subscribe(({ selectedKey }) => { review.disabled = selectedKey === null; });
review.onclick = () => {
  if (note.reportValidity()) bench.requestAction('add-note', { note: note.value });
};`,
  },
};

export const guide = { searchPreset, buildPreset, trendPreset, issuePreset, markdownPreset, design, css, example, actionExample, searchExample, callExample };
