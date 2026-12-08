import { App } from '@modelcontextprotocol/ext-apps';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';

const app = new App({ name: 'MCP2bench', version: '0.1.0' });
const view = document.querySelector('#workbench');
const standalone = document.querySelector('#standalone');
const filterBar = document.querySelector('#filters');
const heading = document.querySelector('thead tr');
const body = document.querySelector('tbody');
const form = document.querySelector('#ask');
const questionLabel = form.querySelector('label');
const question = document.querySelector('#question');
const send = form.querySelector('button[type=submit]');
const selection = document.querySelector('#selection');
const clearSelection = document.querySelector('#clear-selection');
const annotateElement = document.querySelector('#annotate-element');
const cancelAnnotation = document.querySelector('#cancel-annotation');
const annotationHint = document.querySelector('#annotation-hint');
const status = document.querySelector('#status');
const targets = new WeakMap();
const targetLabels = { row: '整行', cell: '单元格', header: '表头', link: '链接', filter: '筛选' };

let table;
let selected;
let hovered;
let annotationMode;
let hasSelectionContext = false;
let sending = false;
let filters = [];

app.ontoolresult = result => {
  if (result.isError || !result.structuredContent) {
    const detail = result.content?.find(item => item.type === 'text')?.text;
    status.textContent = detail ? `工作台无法打开。${detail}` : '工作台无法打开。';
    view.hidden = true;
    return;
  }

  table = result.structuredContent;
  setAnnotationMode();
  view.querySelector('h1').textContent = table.title;
  standalone.href = table.url;
  heading.replaceChildren(...table.columns.map(({ label, path }) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    registerTarget(cell, { type: 'header', name: label, column: { label, path } });
    return cell;
  }));
  const rowHeading = document.createElement('th');
  rowHeading.scope = 'col';
  rowHeading.textContent = table.canAsk ? '选择' : '整行';
  hideOutsideAnnotation(rowHeading);
  heading.prepend(rowHeading);
  filters = table.filters.map(({ id, label, path }, index) => {
    const select = document.createElement('select');
    select.add(new Option('全部', ''));
    const values = table.rows.map(row => row.filterValues[index]);
    for (const value of [...new Set(values)].filter(value => typeof value === 'string' && value).sort()) {
      select.add(new Option(value, value));
    }
    const field = document.createElement('label');
    field.append(`${label} `, select);
    registerTarget(field, { type: 'filter', name: label, filter: { id, path } });
    select.addEventListener('change', renderRows);
    return select;
  });
  filterBar.replaceChildren(...filters.map(select => select.parentElement));
  view.hidden = false;
  status.textContent = '';
  renderRows();
};

function renderRows() {
  const rows = table.rows.filter(row => filters.every(({ value }, index) => !value || row.filterValues[index] === value));
  if (selected?.row && !rows.includes(selected.row)) selectDraft();
  body.replaceChildren();
  for (const row of rows) {
    const line = body.insertRow();
    const rowCell = line.insertCell();
    hideOutsideAnnotation(rowCell);
    const reference = rowReference(row);
    const rowName = reference.rowKey ?? `第 ${line.sectionRowIndex + 1} 行`;
    registerTarget(rowCell, { type: 'row', name: rowName, ...reference }, line);
    if (table.canAsk) {
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'record';
      radio.setAttribute('aria-label', `选择 ${row.key}`);
      radio.checked = selected?.row === row;
      radio.addEventListener('change', () => {
        const context = `工作台选区（记录引用）：${JSON.stringify({ workbench: table.id, ...reference })}`;
        selectDraft({ row, label: row.key, context });
      });
      rowCell.append(radio);
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '整行';
      button.setAttribute('aria-label', `选中${rowName}`);
      rowCell.append(button);
    }
    row.cells.forEach((value, index) => {
      const cell = line.insertCell();
      const label = value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
      const { label: name, path, type } = table.columns[index];
      const column = { label: name, path };
      registerTarget(cell, { type: 'cell', name, value: label, column, ...reference });
      const url = row.links[index];
      if (url && type === 'link') {
        const link = document.createElement('a');
        link.href = url;
        link.textContent = label;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        cell.append(link);
        registerTarget(link, { type: 'link', name, value: label, column, url, ...reference });
      } else {
        cell.textContent = label;
      }
    });
  }
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = heading.cells.length;
    cell.textContent = '暂无记录';
  }
  showSelection();
}

function rowReference(row) {
  const rowKey = table.canAsk ? row.key : undefined;
  const links = [...new Set(row.links.filter(url => url && url !== rowKey))];
  return { ...(rowKey && { rowKey }), source: row.source, ...(links.length && { links }) };
}

function hideOutsideAnnotation(cell) {
  if (table.canAsk) return;
  cell.dataset.annotationRow = '';
  cell.hidden = annotationMode !== 'element';
}

function registerTarget(element, reference, highlight = element) {
  element.dataset.annotationTarget = '';
  targets.set(element, { reference, highlight });
}

function findTarget(element) {
  return targets.get(element.closest('[data-annotation-target]'));
}

function showHover(element) {
  hovered?.removeAttribute('data-annotation-hover');
  hovered = element;
  hovered?.setAttribute('data-annotation-hover', '');
}

function setAnnotationMode(mode) {
  annotationMode = mode;
  const choosingElement = mode === 'element';
  if (mode) view.dataset.annotationMode = mode;
  else delete view.dataset.annotationMode;
  annotateElement.setAttribute('aria-pressed', String(choosingElement));
  cancelAnnotation.hidden = !mode;
  annotationHint.hidden = !choosingElement;
  for (const cell of view.querySelectorAll('[data-annotation-row]')) cell.hidden = !choosingElement;
  for (const cell of view.querySelectorAll('th[data-annotation-target], td[data-annotation-target]:not(:has(input, button))')) {
    if (choosingElement) cell.tabIndex = 0;
    else cell.removeAttribute('tabindex');
  }
  showHover();
  selectDraft();
}

function selectDraft(draft) {
  selected?.highlight?.removeAttribute('data-annotation-selected');
  selected = draft;
  selected?.highlight?.setAttribute('data-annotation-selected', '');
  const checked = body.querySelector('input:checked');
  if (checked && !selected?.row) checked.checked = false;
  status.textContent = '';
  showSelection();
}

function showSelection() {
  selection.parentElement.hidden = !table.canAsk && !annotationMode;
  selection.value = selected?.label ?? (annotationMode ? '未选中元素' : '未选中记录');
  questionLabel.textContent = selected?.shareText ? '附注释（可选）' : '发给当前对话';
  clearSelection.hidden = !selected;
  clearSelection.disabled = sending;
  send.disabled = sending || !(question.value.trim() || selected?.shareText);
}

function setSending(value) {
  sending = value;
  question.readOnly = value;
  for (const control of [annotateElement, cancelAnnotation, ...filters, ...body.querySelectorAll('input, button')]) {
    control.disabled = value;
  }
  showSelection();
}

function selectElement({ reference, highlight }) {
  const value = reference.type === 'filter' ? highlight.querySelector('select').selectedOptions[0].textContent : reference.value;
  const label = [targetLabels[reference.type], reference.name, value].filter(Boolean).join(' · ');
  const context = `工作台选区（元素引用）：${JSON.stringify({ workbench: table.id, ...reference, value })}`;
  selectDraft({ highlight, label, context, shareText: '我标注了工作台中的元素。' });
}

annotateElement.addEventListener('click', () => setAnnotationMode(annotationMode === 'element' ? undefined : 'element'));
function exitAnnotation() {
  setAnnotationMode();
  annotateElement.focus();
}
cancelAnnotation.addEventListener('click', exitAnnotation);
view.addEventListener('pointerover', event => {
  if (annotationMode === 'element' && !sending) showHover(findTarget(event.target)?.highlight);
});
view.addEventListener('pointerleave', () => showHover());
view.addEventListener('pointerdown', event => {
  if (annotationMode === 'element' && event.target.closest('#filters select')) event.preventDefault();
});
view.addEventListener('keydown', event => {
  if (annotationMode !== 'element' || sending) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    exitAnnotation();
    return;
  }
  const target = findTarget(event.target);
  if (!target) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    selectElement(target);
  } else if (event.target.matches('select') && event.key !== 'Tab') {
    event.preventDefault();
  }
});
view.addEventListener('click', event => {
  if (annotationMode !== 'element') return;
  const target = findTarget(event.target);
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  if (!sending) selectElement(target);
}, { capture: true });

view.addEventListener('click', async event => {
  const link = event.target.closest('a');
  if (!link || !app.getHostCapabilities()?.openLinks) return;
  event.preventDefault();
  try {
    const result = await app.openLink({ url: link.href });
    if (result.isError) throw new Error();
  } catch {
    status.textContent = '无法打开链接。';
  }
});

clearSelection.addEventListener('click', () => selectDraft());

question.addEventListener('input', showSelection);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;

  const prompt = question.value.trim() ? question.value : selected.shareText;
  const context = selected?.context;
  setSending(true);
  status.textContent = '正在发送…';
  try {
    let text = prompt;
    const update = context && app.getHostCapabilities()?.updateModelContext
      ? await app.updateModelContext({ content: [{ type: 'text', text: context }] }).catch(() => null)
      : undefined;
    if (update && !update.isError) {
      hasSelectionContext = true;
    } else {
      if (hasSelectionContext) {
        const cleared = await app.updateModelContext({ content: [] });
        if (cleared.isError) throw new Error();
        hasSelectionContext = false;
      }
      if (context) text = `${prompt}\n\n${context}`;
    }
    // Cursor accepts ui/message even when its handshake does not advertise it.
    // A Cursor follow-up can run for over a minute before the host acknowledges it.
    const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }, { timeout: 5 * 60_000 });
    if (result.isError) throw new Error();
    question.value = '';
    status.textContent = '消息已交给当前对话。如果对话提示确认，请确认发送。';
  } catch (error) {
    const draft = selected ? '文字和选区' : '文字';
    status.textContent = error.code === ErrorCode.RequestTimeout
      ? `未收到发送确认。${draft}已保留，重试前请先查看当前对话。`
      : `消息发送失败。${draft}已保留，可以重试。`;
  } finally {
    setSending(false);
  }
});

app.connect().catch(() => {
  status.textContent = '无法连接到当前对话。';
});
