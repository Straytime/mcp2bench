import { mountCustomView } from './custom-view.js';

const { custom, rows } = JSON.parse(document.querySelector('#view-data').textContent);
const filters = Array.from(document.querySelectorAll('.filters select'));
const body = document.querySelector('tbody');
const clear = document.querySelector('#clear');
const count = document.querySelector('#count');
const view = mountCustomView(document.querySelector('#custom'), custom, { onSelect: select });
let visible;
let selectedKey = null;

function select(key) {
  if (key === selectedKey) return;
  selectedKey = key;
  updateSelection();
}

function updateSelection() {
  if (!visible.some(row => row.key === selectedKey)) selectedKey = null;
  clear.hidden = selectedKey === null;
  for (const { key, radio } of visible) {
    if (radio) radio.checked = key === selectedKey;
  }
  view.update(visible, selectedKey);
}

function filterRows() {
  visible = rows.filter(row => filters.every(({ value }, index) => !value || value === row.filterValues[index]));
  count.textContent = `${visible.length} 条记录`;
  if (body) {
    body.replaceChildren(...visible.map(row => row.line));
    if (!visible.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = document.querySelectorAll('th').length;
      cell.textContent = '暂无记录';
    }
  }
  updateSelection();
}

if (body) {
  rows.forEach((row, index) => {
    row.line = body.rows[index];
    row.radio = row.line.querySelector('input[type=radio]');
    row.radio.addEventListener('change', () => select(row.key));
  });
}
for (const filter of filters) {
  filter.addEventListener('change', () => {
    const url = new URL(location.href);
    if (filter.value) url.searchParams.set(filter.name, filter.value);
    else url.searchParams.delete(filter.name);
    history.replaceState(null, '', url);
    filterRows();
  });
}
clear.addEventListener('click', () => select(null));
filterRows();
