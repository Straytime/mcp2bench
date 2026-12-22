import { buildPreset } from './github-presets.js';

const trend = {
  type: 'custom', label: '失败趋势',
  html: `<header><strong></strong><span id="hint" class="muted">点击柱形筛选日期</span>
<button id="clear" aria-label="清除日期筛选" hidden></button></header>
<div class="muted" role="status"></div>
<div id="chart"></div>`,
  css: `header { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space); }
strong { color: var(--accent); font-size: .875rem; }
#hint, #clear { margin-left: auto; }
#clear { padding: .125rem .625rem; border: none; border-radius: 1rem; font-size: .875rem; background: var(--selected); }
[role=status] { margin-top: .25rem; }
#chart { display: grid; grid-template-columns: repeat(7, 1fr); padding: .25rem; margin-top: .25rem;
  background: repeating-linear-gradient(transparent 0 31px, var(--subtle) 31px 32px) 0 -8px; }
#chart[hidden] { display: none; }
#chart button { display: grid; align-content: end; justify-items: center; gap: .25rem; height: 9rem;
  min-width: 0; padding: .25rem 0; border-color: transparent; background: transparent;
  font-variant-numeric: tabular-nums; font-size: .875rem; }
#chart i { width: min(58%, 4rem); min-height: 2px; border-radius: 5px 5px 0 0; background: #479980; }
#chart button:hover:enabled, #chart button[aria-pressed=true] { background: var(--selected); }
#chart button[aria-current=date] i, #chart button[aria-pressed=true] i { background: var(--accent); }
#chart button[aria-current=date] small { color: var(--accent); font-weight: 750; text-decoration: underline; }
#chart small { color: var(--muted); font-size: clamp(.625rem, 3.5vw, .8125rem); }`,
  js: `const chart = document.querySelector('#chart');
const clear = document.querySelector('#clear');
clear.onclick = () => bench.filter(null);
const summary = document.querySelector('strong');
const statusLine = document.querySelector('[role=status]');
const columns = Array.from({ length: 7 }, () => {
  const button = document.createElement('button');
  button.innerHTML = '<span></span><i></i><small></small>';
  chart.append(button);
  return button;
});

bench.subscribe(({ baseRows: rows, selectedKey, filterKeys }) => {
  const dates = new Map();
  let selectedDay, filteredDay;
  for (const { key, record } of rows) {
    const time = Date.parse(record.created_at);
    if (!Number.isFinite(time)) continue;
    const date = new Date(time).toISOString().slice(0, 10);
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push(key);
    if (key === selectedKey) selectedDay = date;
    if (key === filterKeys?.[0]) filteredDay = date;
  }
  chart.hidden = !dates.size;
  document.querySelector('#hint').hidden = chart.hidden || !!filteredDay;
  clear.hidden = !filteredDay;
  if (filteredDay) clear.textContent = filteredDay + ' ×';
  if (chart.hidden) {
    summary.textContent = '';
    statusLine.textContent = rows.length ? '查询样本缺少构建时间' : '查询样本中没有匹配的失败构建';
    return;
  }
  const latest = [...dates.keys()].sort().at(-1);
  const focus = filteredDay ?? selectedDay;
  const end = Date.parse(latest) - Date.parse(focus) >= 7 * 86400000 ? focus : latest;
  const days = columns.map((_, index) =>
    new Date(Date.parse(end) - (6 - index) * 86400000).toISOString().slice(0, 10));
  const counts = days.map(date => dates.get(date)?.length ?? 0);
  const max = Math.max(...counts);
  summary.textContent = counts.reduce((total, n) => total + n) + ' 次失败';
  statusLine.textContent = days[0] + ' 至 ' + end + ' UTC · 仅统计当前查询样本';
  columns.forEach((button, index) => {
    const date = days[index];
    const count = counts[index];
    button.setAttribute('aria-label', date + ' UTC · ' + count + ' 次失败');
    button.setAttribute('aria-pressed', date === filteredDay);
    if (date === selectedDay) button.setAttribute('aria-current', 'date');
    else button.removeAttribute('aria-current');
    button.onclick = () => bench.filter(date === filteredDay ? null : dates.get(date));
    button.disabled = !count;
    button.querySelector('span').textContent = count;
    button.querySelector('i').style.height = (count / max * 5) + 'rem';
    button.querySelector('small').textContent = date.slice(5).replace('-', '/');
  });
});`,
};

export const trendPreset = {
  ...buildPreset,
  preset: { type: 'stack', children: [trend, buildPreset.preset] },
};
