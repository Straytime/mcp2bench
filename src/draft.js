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
  const placeholder = question.placeholder;
  const pick = document.querySelector('#annotate-element');
  const region = document.querySelector('#annotate-region');
  const image = document.querySelector('#crop-preview');
  const exit = document.querySelector('#cancel-annotation');
  const hint = document.querySelector('#annotation-hint');
  const pointHint = '点击高亮元素可换选，按 Esc 退出标注。';
  const preview = document.querySelector('#selection');
  const clear = document.querySelector('#clear-selection');
  const target = elementTargets(data);
  const crop = mountCrop(content, hint, select, onChange);
  let mode;
  let hover;
  let highlightedElement;
  let selection;

  function showHover(element) {
    hover?.removeAttribute('data-annotation-hover');
    hover = element;
    hover?.setAttribute('data-annotation-hover', '');
  }

  function setMode(next) {
    mode = next;
    content.dataset.annotationMode = mode;
    if (mode !== 'element') highlightedElement?.removeAttribute('data-annotation-selected');
    if (crop.active()) crop.stop();
    for (const frame of content.querySelectorAll('iframe')) frame.inert = Boolean(mode);
    pick.setAttribute('aria-pressed', String(mode === 'element'));
    region.setAttribute('aria-pressed', String(mode === 'region'));
    exit.hidden = hint.hidden = !mode;
    announce(hint, mode === 'element' ? pointHint : '拖动框选工作台，按 Esc 退出标注。');
    for (const element of content.querySelectorAll('td[data-annotation-target]:not(:has(button, input)), th[data-annotation-target], #custom')) {
      if (mode === 'element') element.tabIndex = 0;
      else element.removeAttribute('tabindex');
    }
    showHover();
  }

  function select(context, label = '', highlight) {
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
    onChange();
  }

  async function choose({ context, section, highlight }, event) {
    if (pick.disabled) return;
    if (section?.dataset.component === 'custom') {
      const frame = section.querySelector('iframe');
      const box = frame.getBoundingClientRect();
      const value = await frame.inspect({ type: 'point', x: event.clientX - box.left, y: event.clientY - box.top });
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
    announce(hint, pointHint);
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
    select({ workbench: data.id, filters, filterKeys, ...context, value }, label.filter(Boolean).join(' · '), highlight);
  }

  question.addEventListener('input', onChange);
  clear.addEventListener('click', () => select());
  pick.addEventListener('click', () => setMode(mode === 'element' ? '' : 'element'));
  region.addEventListener('click', () => setMode(mode === 'region' ? '' : 'region'));
  exit.addEventListener('click', () => {
    const previous = mode === 'region' ? region : pick;
    setMode('');
    previous.focus();
  });

  content.addEventListener('pointerover', event => {
    if (mode === 'element') showHover(target(event.target)?.highlight);
  });
  content.addEventListener('pointerleave', () => showHover());
  content.addEventListener('pointerdown', event => {
    if (mode === 'region' && !region.disabled) crop.start(event);
    else if (mode && event.target.matches('select')) event.preventDefault();
  });

  document.addEventListener('keydown', event => {
    if (!mode) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      exit.click();
      return;
    }
    if (!content.contains(event.target) || event.key === 'Tab') return;
    event.stopPropagation();
    if (event.target.matches('select, input, textarea')) event.preventDefault();
    if (mode === 'element' && event.target.matches('input[type=radio]') && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      const row = event.target.closest('tr');
      const next = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
      const radio = next?.querySelector('input[type=radio]');
      if (radio) {
        radio.focus();
        choose(target(radio));
      }
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const candidate = target(event.target);
      if (mode === 'element' && candidate) choose(candidate);
    }
  }, true);

  content.addEventListener('auxclick', event => {
    if (mode) event.preventDefault();
  });
  content.addEventListener('click', event => {
    if (!mode) return;
    event.preventDefault();
    event.stopPropagation();
    const candidate = target(event.target);
    if (mode === 'element' && candidate) choose(candidate, event);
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
    quote(text, context) {
      if (pick.disabled) return;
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
      setMode('');
      select();
    },
    setBusy(busy) {
      question.readOnly = busy;
      for (const button of [pick, region, exit, clear]) button.disabled = busy;
    },
  };
}
