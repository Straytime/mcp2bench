import { readFile } from 'node:fs/promises';

export const css = await readFile(new URL('./workbench.css', import.meta.url), 'utf8');
const design = await readFile(new URL('../DESIGN.md', import.meta.url), 'utf8');

const example = {
  id: 'build-duration', title: '构建耗时',
  query: { source: 'ci', tool: 'list_builds' },
  rowKey: '/id',
  columns: [{ label: '分支', path: '/branch' }, { label: '用时（秒）', path: '/seconds' }],
  filters: [{ id: 'branch', label: '分支', path: '/branch' }],
  custom: {
    html: '<h2>用时对比</h2><div id="chart"></div>',
    css: '#chart { display: grid; gap: var(--space); } button { display: grid; gap: var(--space); text-align: left; } progress { width: 100%; }',
    js: `const chart = document.querySelector('#chart');
bench.subscribe(({ rows, selectedKey }) => {
  chart.textContent = rows.length ? '' : '暂无记录';
  const max = Math.max(1, ...rows.map(row => row.record.seconds));
  for (const { key, record } of rows) {
    const item = document.createElement('button');
    item.textContent = record.branch + ' · ' + record.seconds + ' 秒';
    item.setAttribute('aria-pressed', key === selectedKey);
    item.onclick = () => bench.select(key === selectedKey ? null : key);
    const bar = document.createElement('progress');
    bar.max = max;
    bar.value = record.seconds;
    item.append(bar);
    chart.append(item);
  }
});`,
  },
};

export const guide = { design, css, example };
