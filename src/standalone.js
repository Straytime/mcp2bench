import { mountComposer } from './composer.js';
import { mountCustomView } from './custom-view.js';
import { mountPreset } from './preset.js';
import { reviewAction, reviewCall, visibleRows } from './records.js';

function viewData(page) {
  return JSON.parse(page.querySelector('#view-data').textContent);
}

const data = viewData(document);
const composer = mountComposer(data);
if (data.custom || data.preset) mountViews(data, composer.quote);
else if (data.filters.length) document.querySelector('#workbench-content').addEventListener('submit', filterTable);

async function filterTable(event) {
  const form = event.target;
  if (!form.matches('.filters')) return;
  event.preventDefault();
  const url = new URL(location.href);
  url.search = new URLSearchParams(new FormData(form));
  const button = form.querySelector('button');
  const error = document.querySelector('#action-error');
  button.disabled = true;
  error.hidden = true;
  const html = await fetch(url).then(response => response.text()).catch(() => '');
  const page = new DOMParser().parseFromString(html, 'text/html');
  const next = page.querySelector('#workbench-content');
  if (!next?.querySelector('form.filters')) {
    error.textContent = '筛选失败，仍显示上次结果。请检查连接后重试。';
    const reconnect = page.querySelector('main a[href$="/connect"]');
    if (reconnect) error.append(' ', reconnect);
    error.hidden = false;
    button.disabled = false;
    return;
  }
  const refocus = document.activeElement === document.body || form.contains(document.activeElement);
  form.parentElement.replaceChildren(...next.children);
  composer.updateTable(viewData(page));
  history.replaceState(null, '', url);
  if (refocus) document.querySelector('.filters button').focus();
}

function mountViews(data, onQuote) {
  const { id, custom, rows, actions } = data;
  const filters = Array.from(document.querySelectorAll('.filters select'));
  const body = document.querySelector('tbody');
  const clear = document.querySelector('#clear');
  const count = document.querySelector('#count');
  const dialog = document.querySelector('dialog');
  const error = document.querySelector('#action-error');
  const form = dialog.querySelector('form');
  const view = data.preset
    ? mountPreset(document.querySelector('#preset'), data, { onSelect: select, onFilter: filterKeys, replaceRows, confirmCall })
    : mountCustomView(document.querySelector('#custom'), custom, {
        onSelect: select, onAction: requestAction, onQuote, confirmCall,
      });
  let visible, baseRows;
  let selectedKey = null;
  let pending;

  function requestAction(actionId, inputs = {}) {
    if (dialog.open) return;
    const row = visible.find(row => row.key === selectedKey);
    const action = actions.find(action => action.id === actionId);
    let review, args;
    try {
      if (!row) throw new Error('请先选择记录。');
      if (!action) throw new Error('工作台未声明此操作。');
      ({ review, args } = reviewAction(action, row, inputs));
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
      return;
    }
    form.action = `/workbenches/${id}/actions/${review.id}?${new URLSearchParams({ row: review.key })}`;
    form.elements.request.value = JSON.stringify({ review, inputs });
    showReview(review, args);
  }

  async function confirmCall(id, inputs) {
    const binding = data.writes?.find(call => call.id === id);
    if (!binding) return;
    if (dialog.open) throw new Error('请先完成当前核对。');
    const review = reviewCall(binding, inputs);
    showReview(review, review.args);
    const confirmed = await new Promise(resolve => { pending = resolve; });
    if (!confirmed) throw Object.assign(new Error('已取消写入。'), { code: 'cancelled' });
    return review;
  }

  function showReview(review, args) {
    error.hidden = true;
    dialog.querySelector('h2').textContent = review.label ?? '确认写入';
    const source = typeof review.source === 'string' ? review.source : JSON.stringify(review.source);
    const row = review.key === undefined ? '' : `记录 ${review.key} · `;
    dialog.querySelector('p').textContent = `${row}${source} / ${review.tool}`;
    const details = dialog.querySelector('dl');
    details.replaceChildren();
    for (const [name, value] of Object.entries(args)) {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = name;
      description.textContent = review.label && typeof value === 'string' ? value : JSON.stringify(value);
      details.append(term, description);
    }
    dialog.showModal();
  }

  function closeReview(confirmed) {
    pending?.(confirmed);
    pending = undefined;
    dialog.close();
  }

  dialog.querySelector('[type=button]').addEventListener('click', () => closeReview(false));
  dialog.addEventListener('cancel', () => closeReview(false));
  form.addEventListener('submit', event => {
    if (pending) {
      event.preventDefault();
      closeReview(true);
      return;
    }
    form.querySelector('[type=submit]').disabled = true;
  });

  function select(key) {
    if (dialog.open || key === selectedKey) return;
    selectedKey = key;
    updateSelection();
  }

  function updateSelection() {
    error.hidden = true;
    data.current = visible.find(row => row.key === selectedKey);
    if (!data.current) selectedKey = null;
    if (count) count.textContent = visible.length || rows.length || filters.length ? `${visible.length} 条记录` : '';
    if (clear) clear.hidden = selectedKey === null;
    for (const { key, radio } of visible) {
      if (radio) radio.checked = key === selectedKey;
    }
    view.update(visible, selectedKey, data.preset && { baseRows, filterKeys: data.filterKeys });
  }

  function filterKeys(keys) {
    data.filterKeys = keys;
    const keep = keys && new Set(keys);
    visible = keep ? baseRows.filter(row => keep.has(row.key)) : baseRows;
    updateSelection();
  }

  function replaceRows(next) {
    baseRows = next;
    selectedKey = null;
    filterKeys(null);
  }

  function filterRows() {
    visible = baseRows = visibleRows(rows, filters);
    data.filterKeys = null;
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
      for (const button of row.line.querySelectorAll('.row-actions button')) {
        button.addEventListener('click', () => {
          select(row.key);
          requestAction(button.value);
        });
      }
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
  clear?.addEventListener('click', () => select(null));
  filterRows();
}
