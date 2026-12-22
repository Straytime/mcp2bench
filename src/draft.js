import { mountCrop } from './crop.js';
import { announce } from './notice.js';

const labels = { cell: '单元格', row: '整行', link: '链接', header: '表头', filter: '筛选', custom: '自定义视图', component: '组件' };

function elementTargets({ rows, columns, filters, custom }) {
  const targets = new WeakMap();
  function register(element, context, highlight = element) {
    element.dataset.annotationTarget = '';
    targets.set(element, { context, highlight });
  }

  document.querySelectorAll('.filters label').forEach((label, i) => {
    register(label, { type: 'filter', filter: filters[i] });
  });
  for (const button of document.querySelectorAll('form.filters button, #clear')) {
    register(button, { type: 'component', component: 'button', value: button.textContent });
  }
  const offset = custom ? 1 : 0;
  if (custom) register(document.querySelector('#custom'), { type: 'custom' });
  const heading = document.querySelector('thead tr');
  if (heading) {
    columns.forEach((column, i) => register(heading.cells[i + offset], { type: 'header', column }));
    if (!custom) {
      const title = document.createElement('th');
      title.className = 'row-picker';
      title.textContent = '整行';
      heading.append(title);
    }
  }
  document.querySelectorAll('tbody tr').forEach((line, index) => {
    const row = rows[index];
    if (!row) return;
    const identity = { source: row.source, rowKey: row.key, rowPosition: row.rowPosition };
    for (const button of line.querySelectorAll('.row-actions button')) {
      register(button, { type: 'component', component: 'button', value: button.textContent, ...identity });
    }
    const cells = columns.map((column, i) => {
      const cell = line.cells[i + offset];
      const link = cell.querySelector('a');
      const value = cell.textContent;
      const field = { ...identity, column, value };
      register(cell, { type: 'cell', ...field });
      if (link) register(link, { type: 'link', ...field, url: link.href });
      return { label: column.label, path: column.path, value };
    });
    const handle = custom ? line.cells[0] : line.insertCell();
    if (!custom) {
      handle.className = 'row-picker';
      handle.innerHTML = '<button type="button">整行</button>';
    }
    register(handle, { type: 'row', ...identity, cells }, line);
  });
  return element => {
    const section = element.closest('[data-component]');
    if (!section) return targets.get(element.closest('[data-annotation-target]'));
    return { section, highlight: element.closest('[data-key]') ?? section };
  };
}

function visibleContent(node) {
  if (node.hidden) return '';
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (node.tagName === 'SELECT') return node.selectedOptions[0]?.textContent;
  if (node.tagName === 'TEXTAREA' || node.tagName === 'INPUT' && node.type !== 'radio') return node.value;
  return Array.from(node.childNodes, visibleContent).filter(Boolean).join('\n');
}

export function mountDraft(data, onChange) {
  const content = document.querySelector('#workbench-content');
  const question = document.querySelector('#question');
  const ask = document.querySelector('#ask-agent');
  const placeholder = question.placeholder;
  const pick = document.querySelector('#annotate');
  const image = document.querySelector('#crop-preview');
  const exit = document.querySelector('#cancel-annotation');
  const hint = document.querySelector('#annotation-hint');
  const pointHint = '点击选取元素，拖动截取画面。按 Esc 退出标注。';
  const preview = document.querySelector('#selection');
  const clear = document.querySelector('#clear-selection');
  let target = elementTargets(data);
  const crop = mountCrop(content, hint, point, select, onChange);
  let annotating = false;
  let hover;
  let highlightedElement;
  let selection;

  function showDraft(open, focus = true) {
    if (!open && annotating) setMode(false);
    question.form.hidden = !open;
    ask.setAttribute('aria-expanded', String(open));
    if (focus) (open ? question : ask).focus({ preventScroll: true });
  }

  ask.addEventListener('click', () => showDraft(question.form.hidden));

  function showHover(element) {
    hover?.removeAttribute('data-annotation-hover');
    hover = element;
    hover?.setAttribute('data-annotation-hover', '');
  }

  function setMode(next) {
    annotating = next;
    content.toggleAttribute('data-annotation-mode', annotating);
    if (!annotating) highlightedElement?.removeAttribute('data-annotation-selected');
    if (crop.active()) crop.stop();
    for (const frame of content.querySelectorAll('iframe')) frame.inert = annotating;
    pick.setAttribute('aria-pressed', String(annotating));
    exit.hidden = hint.hidden = !annotating;
    announce(hint, pointHint);
    for (const element of content.querySelectorAll('td[data-annotation-target]:not(:has(button, input)), th[data-annotation-target], #custom')) {
      if (annotating) element.tabIndex = 0;
      else element.removeAttribute('tabindex');
    }
    showHover();
  }

  function select(context, label = '', highlight, focus) {
    announce(hint, pointHint);
    highlightedElement?.removeAttribute('data-annotation-selected');
    highlightedElement = highlight;
    highlightedElement?.setAttribute('data-annotation-selected', '');
    selection = context;
    if (selection?.png) image.src = 'data:image/png;base64,' + selection.png;
    else image.removeAttribute('src');
    image.hidden = !selection?.png;
    preview.value = label;
    question.placeholder = selection ? '可选填说明…' : placeholder;
    clear.hidden = !selection;
    if (selection) showDraft(true, focus);
    onChange();
  }

  function point(event) {
    const candidate = target(event.target);
    if (candidate) choose(candidate, event);
  }

  async function choose({ context, section, highlight }, event) {
    if (pick.disabled) return;
    if (section?.dataset.component === 'custom') {
      const frame = section.querySelector('iframe');
      const box = frame.getBoundingClientRect();
      const value = await frame.inspect({ type: 'point', x: event.clientX - box.left, y: event.clientY - box.top });
      if (!annotating) return;
      if (!value?.trim()) return announce(hint, '未读到元素内容，原稿已保留。请重新点选。', 'alert');
      context = { type: 'component', component: 'custom', label: frame.title, value };
    } else if (section) {
      const key = highlight.dataset.key;
      const row = key === undefined ? section.row : section.rows.find(row => row.key === key);
      const label = section.querySelector(':scope > h2')?.textContent;
      const value = Array.from(highlight.children).filter(node => node.tagName !== 'H2')
        .map(visibleContent).filter(Boolean).join('\n');
      context = {
        type: 'component', component: section.dataset.component, label, value, ...section.quoteContext,
        ...(row && { rowKey: row.key, source: row.source, record: row.record }),
      };
    }
    const params = new URLSearchParams(location.search);
    const filters = {};
    for (const { id } of data.filters) {
      const applied = params.get(id);
      if (applied) filters[id] = applied;
    }
    if (context.type === 'custom' && data.current) {
      const { key, source, record } = data.current;
      context = { ...context, rowKey: key, source, record };
    }
    const value = context.filter ? highlight.querySelector('select').selectedOptions[0].textContent : context.value;
    const record = context.rowKey ? `记录 ${context.rowKey}` : context.rowPosition ? `原表第 ${context.rowPosition} 行` : '';
    const label = [context.label ?? labels[context.type], context.column?.label, context.filter?.label, value, record];
    if (context.type === 'custom') label.push(...Object.values(filters));
    const filterKeys = data.filterKeys ?? undefined;
    const focus = !event?.key?.startsWith('Arrow');
    select({ workbench: data.id, filters, filterKeys, ...context, value }, label.filter(Boolean).join(' · '), highlight, focus);
  }

  question.addEventListener('input', onChange);
  clear.addEventListener('click', () => select());
  pick.addEventListener('click', () => setMode(!annotating));
  exit.addEventListener('click', () => {
    setMode(false);
    pick.focus({ preventScroll: true });
  });

  content.addEventListener('pointerover', event => {
    if (annotating) showHover(target(event.target)?.highlight);
  });
  content.addEventListener('pointerleave', () => showHover());
  content.addEventListener('pointerdown', event => {
    if (annotating && !pick.disabled) crop.start(event);
  });

  document.addEventListener('keydown', event => {
    if (!annotating) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      exit.click();
      return;
    }
    if (!content.contains(event.target) || event.key === 'Tab') return;
    event.stopPropagation();
    if (event.target.matches('select, input, textarea')) event.preventDefault();
    if (event.target.matches('input[type=radio]') && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      const row = event.target.closest('tr');
      const next = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
      const radio = next?.querySelector('input[type=radio]');
      if (radio) {
        radio.focus();
        choose(target(radio), event);
      }
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      point(event);
    }
  }, true);

  content.addEventListener('auxclick', event => {
    if (annotating) event.preventDefault();
  });
  content.addEventListener('click', event => {
    if (!annotating) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.detail) point(event);
  }, true);

  async function prepareMessage() {
    let message = `工作台：${data.id}`;
    if (selection) {
      const response = await fetch('/selections', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection),
      }).catch(() => null);
      if (!response?.ok) throw new Error('无法暂存选区。原稿已保留，请确认运行器可用后重试。');
      const reference = await response.text();
      message += `\n请调用 read_workbench_selection(${JSON.stringify({ reference })}) 读取选区（10 分钟内有效）。`;
    }
    if (question.value.trim()) message += `\n\n${question.value}`;
    return message;
  }

  return {
    prepareMessage,
    updateTable(next) {
      data = next;
      target = elementTargets(data);
    },
    quote(text, context) {
      if (pick.disabled) return;
      if (typeof text !== 'string' || !text.trim()) {
        showDraft(true);
        return announce(document.querySelector('#ask-status'), '请先在工作台中选中要摘录的文字。', 'alert');
      }
      const quote = { workbench: data.id, type: 'quote', text };
      for (const field of ['title', 'url', 'query']) {
        const value = context?.[field];
        if (typeof value === 'string' && value.trim()) quote[field] = value;
      }
      const source = [quote.title, quote.query && `搜索词「${quote.query}」`, quote.url].filter(Boolean).join(' · ');
      select(quote, [`摘录「${text}」`, source].filter(Boolean).join('\n'));
    },
    valid: () => !crop.active() && Boolean(selection || question.value.trim()),
    clear() {
      question.value = '';
      setMode(false);
      select();
    },
    setBusy(busy) {
      question.readOnly = busy;
      for (const button of [pick, exit, clear]) button.disabled = busy;
    },
  };
}
