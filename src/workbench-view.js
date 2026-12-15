import { App } from '@modelcontextprotocol/ext-apps';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { snapdom } from '@zumer/snapdom';
import { mountCustomView } from './custom-view.js';

const app = new App({ name: 'MCP2bench', version: '0.1.0' });
const view = document.querySelector('#workbench');
const content = document.querySelector('#workbench-content');
const outline = document.querySelector('#drag-outline');
const preview = document.querySelector('#crop-preview');
const standalone = document.querySelector('#standalone');
const filterBar = document.querySelector('#filters');
const heading = document.querySelector('thead tr');
const custom = document.querySelector('#custom');
const review = document.querySelector('#review-action');
const body = document.querySelector('tbody');
const form = document.querySelector('#ask');
const questionLabel = form.querySelector('label');
const question = document.querySelector('#question');
const send = form.querySelector('button[type=submit]');
const selection = document.querySelector('#selection');
const clearSelection = document.querySelector('#clear-selection');
const annotateElement = document.querySelector('#annotate-element');
const annotateRegion = document.querySelector('#annotate-region');
const cancelAnnotation = document.querySelector('#cancel-annotation');
const annotationHint = document.querySelector('#annotation-hint');
const status = document.querySelector('#status');
const targets = new WeakMap();
const targetLabels = { row: '整行', cell: '单元格', header: '表头', link: '链接', filter: '筛选', custom: '自定义视图' };

let table;
let visible = [];
let customView;
let selected;
let hovered;
let annotationMode;
let drag;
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
  customView = undefined;
  setAnnotationMode();
  view.querySelector('h1').textContent = table.title;
  standalone.href = table.url;
  standalone.textContent = table.custom ? '在独立网页打开自定义视图' : '独立网页';
  document.querySelector('#records').hidden = !table.columns.length;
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
    select.name = id;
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
  custom.hidden = !table.custom;
  if (table.custom) {
    registerTarget(custom, { type: 'custom', name: table.title });
    customView = mountCustomView(custom, table.custom, { onSelect: selectRecord, onAction: requestAction });
  }
  view.hidden = false;
  status.textContent = '';
  renderRows();
};

function renderRows() {
  visible = table.rows.filter(row => filters.every(({ value }, index) => !value || row.filterValues[index] === value));
  body.replaceChildren();
  if (table.columns.length) renderTable();
  if (selected?.row && !visible.includes(selected.row)) selectDraft();
  else customView?.update(visible, selected?.row?.key ?? null);
  showSelection();
}

function renderTable() {
  for (const row of visible) {
    const line = body.insertRow();
    const rowCell = line.insertCell();
    hideOutsideAnnotation(rowCell);
    const reference = rowReference(row);
    const rowName = reference.rowKey ?? `第 ${reference.rowPosition} 行（未筛选）`;
    const values = row.cells.map(value => value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value ?? ''));
    const rowTarget = { type: 'row', name: rowName, ...reference };
    if (!table.canAsk) {
      rowTarget.cells = table.columns.map(({ label, path }, index) => ({ label, path, value: values[index] }));
    }
    registerTarget(rowCell, rowTarget, line);
    if (table.canAsk) {
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'record';
      radio.value = row.key;
      radio.setAttribute('aria-label', `选择 ${row.key}`);
      radio.checked = selected?.row === row;
      radio.addEventListener('change', () => {
        if (annotationMode === 'element') {
          selectElement(findTarget(radio));
          return;
        }
        selectRecord(row.key);
      });
      rowCell.append(radio);
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '整行';
      button.setAttribute('aria-label', `选中${rowName}`);
      rowCell.append(button);
    }
    values.forEach((label, index) => {
      const cell = line.insertCell();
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
  if (!visible.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = heading.cells.length;
    cell.textContent = '暂无记录';
  }
}

function selectRecord(key) {
  if (sending || annotationMode || key === (selected?.row?.key ?? null)) return;
  const row = visible.find(row => row.key === key);
  if (!row) return selectDraft();
  const context = `工作台选区（记录引用）：${JSON.stringify({ workbench: table.id, ...rowReference(row) })}`;
  selectDraft({ row, label: row.key, context });
}

function rowReference(row) {
  const rowKey = table.canAsk ? row.key : undefined;
  const links = [...new Set(row.links.filter(url => url && url !== rowKey))];
  // Without a configured key, the runner supplies the zero-based position in the opened table.
  const identity = table.canAsk ? { rowKey } : { rowPosition: Number(row.key) + 1 };
  return { ...identity, source: row.source, ...(links.length && { links }) };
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
  stopDrag();
  const choosingElement = mode === 'element';
  custom.tabIndex = choosingElement ? 0 : -1;
  if (mode) view.dataset.annotationMode = mode;
  else delete view.dataset.annotationMode;
  annotateElement.setAttribute('aria-pressed', String(choosingElement));
  annotateRegion.setAttribute('aria-pressed', String(mode === 'region'));
  cancelAnnotation.hidden = !mode;
  annotationHint.hidden = !mode;
  annotationHint.textContent = choosingElement
    ? '点击高亮的元素。可换选，按 Esc 退出。'
    : '拖动框选工作台内容。可重新框选，按 Esc 退出。';
  for (const cell of view.querySelectorAll('[data-annotation-row]')) cell.hidden = !choosingElement;
  for (const cell of view.querySelectorAll('th[data-annotation-target], td[data-annotation-target]:not(:has(input, button))')) {
    if (choosingElement) cell.tabIndex = 0;
    else cell.removeAttribute('tabindex');
  }
  showHover();
  selectDraft();
}

function selectDraft(draft) {
  review.hidden = true;
  review.onclick = null;
  selected?.highlight?.removeAttribute('data-annotation-selected');
  selected = draft;
  selected?.highlight?.setAttribute('data-annotation-selected', '');
  if (selected?.png) preview.src = selected.png;
  else preview.removeAttribute('src');
  preview.hidden = !selected?.png;
  for (const radio of body.querySelectorAll('input')) radio.checked = radio.value === selected?.row?.key;
  customView?.update(visible, selected?.row?.key ?? null);
  status.textContent = '';
  showSelection();
}

function showSelection() {
  selection.parentElement.hidden = !table.canAsk && !annotationMode;
  const emptyLabel = { element: '未选中元素', region: '未框选区域' }[annotationMode] ?? '未选中记录';
  selection.value = selected?.label ?? emptyLabel;
  questionLabel.textContent = selected?.shareText ? '附注释（可选）' : '发给当前对话';
  clearSelection.hidden = !selected;
  clearSelection.disabled = sending || Boolean(drag?.capturing);
  send.disabled = sending || Boolean(drag) || !(question.value.trim() || selected?.shareText);
}

function setSending(value) {
  sending = value;
  question.readOnly = value;
  for (const control of [annotateElement, annotateRegion, cancelAnnotation, ...filters, ...body.querySelectorAll('input, button')]) {
    control.disabled = value;
  }
  showSelection();
}

function selectElement({ reference, highlight }) {
  if (reference.type === 'custom') {
    const active = filters.filter(select => select.value).map(({ name, value }) => [name, value]);
    reference = { ...reference, filters: Object.fromEntries(active) };
  }
  const value = reference.type === 'filter' ? highlight.querySelector('select').selectedOptions[0].textContent : reference.value;
  const label = [targetLabels[reference.type], reference.name, value].filter(Boolean).join(' · ');
  const context = `工作台选区（元素引用）：${JSON.stringify({ workbench: table.id, ...reference, value })}`;
  selectDraft({ highlight, label, context, shareText: '我标注了工作台中的元素。' });
}

annotateElement.addEventListener('click', () => setAnnotationMode(annotationMode === 'element' ? undefined : 'element'));
annotateRegion.addEventListener('click', () => setAnnotationMode(annotationMode === 'region' ? undefined : 'region'));
function exitAnnotation() {
  const control = annotationMode === 'region' ? annotateRegion : annotateElement;
  setAnnotationMode();
  control.focus();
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
  if (!annotationMode || sending) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    exitAnnotation();
    return;
  }
  if (annotationMode !== 'element') return;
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
  if (annotationMode === 'region' && content.contains(event.target)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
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
  await openLink(link.href);
});

async function openLink(url) {
  try {
    const result = await app.openLink({ url });
    if (result.isError) throw new Error();
  } catch {
    status.textContent = `无法打开链接。请复制到浏览器中打开 ${url}`;
  }
}

function requestAction(id, inputs) {
  if (sending || annotationMode) return;
  const action = table.actions?.find(item => item.id === id);
  review.hidden = true;
  if (!action || !selected?.row) {
    status.textContent = action ? '请先选择一条记录。' : '工作台未声明此操作。';
    return;
  }
  const key = selected.row.key;
  status.textContent = '';
  review.textContent = `在独立网页确认「${action.label}」 · ${key}`;
  review.hidden = false;
  review.onclick = async () => {
    review.disabled = true;
    try {
      const reference = await stage('stage_workbench_draft', { workbench: table.id, id, key, inputs });
      const url = `${table.url}/drafts/${reference}`;
      if (app.getHostCapabilities()?.openLinks) await openLink(url);
      else status.textContent = `请复制到浏览器中确认操作 ${url}`;
    } catch {
      status.textContent = '无法传递草稿。请在独立网页重新填写。';
    } finally {
      review.disabled = false;
    }
  };
}

clearSelection.addEventListener('click', () => selectDraft());

function stopDrag() {
  drag = undefined;
  outline.hidden = true;
}

function cropBounds({ clientX, clientY }) {
  const box = content.getBoundingClientRect();
  const x = Math.ceil(Math.max(0, box.left, Math.min(drag.x, clientX)));
  const y = Math.ceil(Math.max(0, box.top, Math.min(drag.y, clientY)));
  const right = Math.floor(Math.min(window.innerWidth, box.right, Math.max(drag.x, clientX)));
  const bottom = Math.floor(Math.min(window.innerHeight, box.bottom, Math.max(drag.y, clientY)));
  return { x, y, width: right - x, height: bottom - y };
}

content.addEventListener('pointerdown', event => {
  if (annotationMode !== 'region' || sending || drag || event.button !== 0) return;
  event.preventDefault();
  content.setPointerCapture(event.pointerId);
  drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
  showSelection();
});

content.addEventListener('pointermove', event => {
  if (!drag || drag.pointer !== event.pointerId || drag.capturing) return;
  const { x, y, width, height } = cropBounds(event);
  outline.hidden = width <= 0 || height <= 0;
  outline.style.left = `${x}px`;
  outline.style.top = `${y}px`;
  outline.style.width = `${width}px`;
  outline.style.height = `${height}px`;
});

function cancelDrag(event) {
  if (!drag || drag.pointer !== event.pointerId || drag.capturing) return;
  stopDrag();
  showSelection();
}

content.addEventListener('pointercancel', cancelDrag);
content.addEventListener('lostpointercapture', cancelDrag);
content.addEventListener('pointerup', async event => {
  if (!drag || drag.pointer !== event.pointerId || drag.capturing) return;
  const { x, y, width, height } = cropBounds(event);
  if (width <= 0 || height <= 0) {
    cancelDrag(event);
    return;
  }

  // A sandboxed iframe cannot be captured by the parent document.
  const box = custom.getBoundingClientRect();
  if (!custom.hidden && x < box.right && x + width > box.left && y < box.bottom && y + height > box.top) {
    stopDrag();
    selectDraft();
    status.textContent = '自定义视图无法截图。请用「点选元素」标注视图，或选中记录后提问。';
    return;
  }

  const capturing = drag;
  capturing.capturing = true;
  outline.hidden = true;
  showSelection();
  status.textContent = '正在生成裁剪预览…';
  try {
    const capture = await snapdom(content, {
      clip: { x: x + window.scrollX, y: y + window.scrollY, width, height },
      embedFonts: false,
      backgroundColor: 'Canvas',
      dpr: 1,
      outerShadows: false,
    });
    const canvas = await capture.toCanvas();
    if (drag !== capturing) return;
    selectDraft({ png: canvas.toDataURL('image/png'), label: '框选区域', shareText: '我框选了工作台中的区域。' });
  } catch {
    if (drag === capturing) status.textContent = '无法生成裁剪预览。请重新框选。';
  } finally {
    if (drag === capturing) {
      stopDrag();
      showSelection();
    }
  }
});

async function stage(name, args) {
  const result = await app.callServerTool({ name, arguments: args });
  const reference = result.content[0]?.text;
  if (result.isError || !reference) throw new Error();
  return reference;
}

async function stageCrop(png) {
  const reference = await stage('stage_workbench_crop', { png: png.slice('data:image/png;base64,'.length) });
  return `工作台选区（裁剪图）：工作台 ${table.id}，图片引用 ${reference}。请调用 read_workbench_crop 并传入 reference 读取裁剪图，再根据图像回复。`;
}

async function clearSelectionContext() {
  const result = await app.updateModelContext({ content: [] });
  if (result.isError) throw new Error();
  hasSelectionContext = false;
}

question.addEventListener('input', showSelection);
// Some hosts block form submission before dispatching the submit event.
send.addEventListener('click', async event => {
  event.preventDefault();
  if (send.disabled) return;

  const prompt = question.value.trim() ? question.value : selected.shareText;
  const png = selected?.png;
  let preparingCrop = Boolean(png);
  let stagedSelection = false;
  setSending(true);
  status.textContent = '正在发送…';
  try {
    const context = png ? await stageCrop(png) : selected?.context;
    preparingCrop = false;
    let text = prompt;
    const update = context && app.getHostCapabilities()?.updateModelContext
      ? await app.updateModelContext({ content: [{ type: 'text', text: context }] }).catch(() => null)
      : undefined;
    if (update && !update.isError) {
      hasSelectionContext = true;
      stagedSelection = true;
    } else {
      if (hasSelectionContext) await clearSelectionContext();
      if (context) text = `${prompt}\n\n${context}`;
    }
    // Cursor accepts ui/message even when its handshake does not advertise it.
    // A Cursor follow-up can run for over a minute before the host acknowledges it.
    const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }, { timeout: 5 * 60_000 });
    if (result.isError) throw new Error();
    question.value = '';
    status.textContent = png
      ? '裁剪图引用已交给当前对话。Agent 可以读取预览中的图片。'
      : '消息已交给当前对话。如果对话提示确认，请确认发送。';
  } catch (error) {
    const timedOut = error.code === ErrorCode.RequestTimeout;
    if (stagedSelection && !timedOut) await clearSelectionContext().catch(() => {});
    const draft = selected ? '文字和选区' : '文字';
    if (preparingCrop) {
      status.textContent = '图片发送失败。文字和选区已保留，可以重试。';
    } else {
      status.textContent = timedOut
        ? `未收到发送确认。${draft}已保留，重试前请先查看当前对话。`
        : `消息发送失败。${draft}已保留，可以重试。`;
    }
  } finally {
    setSending(false);
  }
});

app.connect().catch(() => {
  status.textContent = '无法连接到当前对话。';
});
