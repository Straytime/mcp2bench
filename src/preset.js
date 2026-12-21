import { invokeCall } from './invoke-call.js';
import { mountCustomView } from './custom-view.js';
import '@ui-sdk/web/tabs';
import { readPointer, webUrl } from './records.js';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function display(value) {
  if (value == null) return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function fieldValue(record, { path, type }) {
  const value = readPointer(record, path);
  const url = type === 'link' && webUrl(value);
  if (!url) return display(value);
  const link = element('a', value);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noreferrer';
  return link;
}

function receiptKey(value, { paths, as }) {
  for (const source of paths) {
    let key;
    if (typeof source === 'string') {
      key = readPointer(value, source);
    } else {
      const url = webUrl(readPointer(value, source.path));
      if (!url) continue;
      const segments = new URL(url).pathname.split('/');
      if (segments.at(-2) !== source.numberAfter || !/^\d+$/.test(segments.at(-1))) continue;
      key = Number(segments.at(-1));
    }
    if (as === 'positiveInteger') {
      if (Number.isSafeInteger(key) && key > 0) return key;
    } else if (typeof key === 'number' || (typeof key === 'string' && key.trim())) return key;
  }
}

function listItem({ key, record }, fields, onSelect) {
  const item = element('button');
  item.type = 'button';
  item.dataset.key = key;
  const [title, ...values] = fields.map(field => readPointer(record, field.path));
  const meta = values.filter(value => value != null && value !== '').map(display);
  item.append(element('strong', display(title)));
  if (meta.length) item.append(element('small', meta.join(' · ')));
  item.onclick = () => onSelect(key);
  return item;
}

function tableRow({ key, record }, fields, onSelect, group) {
  const row = element('tr');
  row.dataset.key = key;
  const radio = element('input');
  radio.type = 'radio';
  radio.name = group;
  radio.setAttribute('aria-label', '选择 ' + key);
  row.insertCell().append(radio);
  for (const field of fields) row.insertCell().append(fieldValue(record, field));
  row.onclick = event => {
    if (!event.target.closest('a')) onSelect(key);
  };
  return row;
}

function recordsView(section, { type, fields }, onSelect, group) {
  const wrapper = element('div');
  section.append(wrapper);
  let body = wrapper;
  if (type === 'table') {
    wrapper.className = 'table-scroll';
    const table = element('table');
    const heading = table.createTHead().insertRow();
    for (const name of ['选择', ...fields.map(field => field.label)]) heading.append(element('th', name));
    body = table.createTBody();
    wrapper.append(table);
  } else {
    wrapper.className = 'bench-list';
  }

  let previous, previousSelection;
  return (rows, selected, loaded = true) => {
    if (rows !== previous) {
      previous = section.rows = rows;
      const item = type === 'table' ? tableRow : listItem;
      body.replaceChildren(...rows.map(row => item(row, fields, onSelect, group)));
      if (!rows.length && loaded) {
        if (type === 'table') {
          const cell = body.insertRow().insertCell();
          cell.colSpan = fields.length + 1;
          cell.textContent = '暂无记录';
        } else body.append(element('p', '暂无记录'));
      }
    }
    for (const item of body.querySelectorAll('[data-key]')) {
      const active = item.dataset.key === selected?.key;
      if (type === 'table') item.querySelector('input').checked = active;
      else item.setAttribute('aria-pressed', active);
      if (active && selected !== previousSelection) {
        item.scrollIntoView?.({ block: 'nearest', inline: 'nearest', container: 'nearest' });
      }
    }
    previousSelection = selected;
  };
}

export function mountPreset(container, data, { onSelect, onFilter, replaceRows, confirmCall }) {
  const { preset, calls = [] } = data;
  const callsById = new Map(calls.map(call => [call.id, call]));
  const selectionReads = new Set();
  for (const { id, access, inputArgs } of calls) {
    if (access === 'read' && Object.values(inputArgs ?? {}).some(ref => ref.selected !== undefined)) selectionReads.add(id);
  }
  const updates = [];
  const inputs = new Map();
  const required = new Set();
  const results = new Map();
  let rows, selected, collection, filters;

  function refresh() {
    for (const update of updates) update(rows, selected);
  }

  function inputValue({ control, options }) {
    if (options) return options[control.selectedIndex].value;
    return control.type === 'search' ? control.value.trim() : control.value;
  }

  function setInput(id, value) {
    const input = inputs.get(id);
    if (!input || input.control.readOnly) return;
    const { control, options } = input;
    if (options) {
      const index = options.findIndex(option => option.value === value);
      if (index < 0) return;
      control.selectedIndex = index;
    } else {
      if (typeof value !== 'string') return;
      control.value = value;
    }
    refresh();
  }

  function resolve(ref) {
    if (ref.input) return inputValue(inputs.get(ref.input));
    if (ref.receipt) return results.get(ref.receipt)?.receipt;
    if (ref.result) return readPointer(results.get(ref.result)?.value, ref.path);
    if (ref.submitted) return results.get(ref.submitted)?.inputs[ref.name];
    const value = readPointer(selected?.record, ref.selected);
    return value == null && 'fallback' in ref ? ref.fallback : value;
  }

  function displayRecord(section, from) {
    section.row = !from || selectionReads.has(from) ? selected : undefined;
    if (!from) return selected?.record;
    const result = results.get(from);
    return result?.error?.result ?? result?.value;
  }

  function bindings(refs) {
    return Object.fromEntries(Object.entries(refs).map(([name, ref]) => [name, resolve(ref)]));
  }

  function locked(id) {
    const state = results.get(id);
    return state && (state.pending || 'receipt' in state || state.error?.code === 'no-reply');
  }

  function blocked(call) {
    return locked(call.id) || Object.values(call.inputArgs ?? {}).some(ref =>
      required.has(ref.input) && !resolve(ref).trim());
  }

  async function run(id) {
    const call = callsById.get(id);
    const request = { inputs: bindings(call.inputArgs ?? {}), pending: true };
    results.set(id, request);
    const listing = collection?.from === id;
    if (listing) replaceRows([]);
    else refresh();
    try {
      const missing = Object.keys(request.inputs).find(key => request.inputs[key] === undefined);
      if (missing) throw new Error('缺少参数 ' + missing + '，请先选择记录或完成上一步。');
      request.value = await invokeCall({ id, inputs: request.inputs, raw: call.raw }, confirmCall);
      if (results.get(id) !== request) return;
      request.pending = false;
      if (call.receipt) {
        request.receipt = receiptKey(request.value, call.receipt);
        if (request.receipt === undefined) throw new Error(call.receipt.missing);
      }
      if (listing) {
        const records = readPointer(request.value, collection.path ?? '');
        if (!Array.isArray(records)) throw new Error('未在返回内容中找到记录列表。');
        replaceRows(records.map((record, index) => ({ key: String(index), record, source: call.source })));
      } else refresh();
    } catch (error) {
      request.error = error;
      request.pending = false;
      if (results.get(id) === request) refresh();
    }
  }

  function feedback(section, id, pending) {
    const { receipt } = callsById.get(id);
    const message = element('div');
    section.append(message);
    updates.push(() => {
      const state = results.get(id);
      const error = state?.error;
      message.setAttribute('role', error && error.code !== 'cancelled' ? 'alert' : 'status');
      message.textContent = state?.pending ? pending : error?.message ?? '';
      if (error?.code === 'failed') message.prepend('调用失败 · ');
      if (state?.receipt !== undefined) {
        if (receipt.linkPrefix) {
          const link = element('a', receipt.label + ' #' + state.receipt);
          link.href = receipt.linkPrefix + encodeURIComponent(state.receipt);
          link.target = '_blank';
          link.rel = 'noreferrer';
          message.append(link);
        } else message.textContent = receipt.label;
      }
      if (error?.reconnectUrl) {
        const link = element('a', '重新连接来源');
        link.href = error.reconnectUrl;
        link.target = '_blank';
        message.append(' ', link);
      }
    });
  }

  function select(key) {
    onSelect(key);
    if (key !== null && collection?.onSelect) run(collection.onSelect);
  }

  function render(component) {
    const { type, label, children, fields, path, value, from } = component;
    const section = element('section');
    section.dataset.component = type;
    if (type === 'search') {
      const input = element('input');
      input.type = 'search';
      input.oninput = refresh;
      input.name = component.id;
      input.setAttribute('aria-label', label);
      input.placeholder = component.placeholder ?? '';
      inputs.set(component.id, { control: input });
      const button = element('button', label);
      button.className = 'primary';
      button.type = 'button';
      button.onclick = () => {
        if (input.value.trim()) run(component.call);
      };
      input.onkeydown = event => {
        if (event.key === 'Enter' && !event.isComposing) button.click();
      };
      section.append(input, button);
      feedback(section, component.call, '正在搜索…');
      return section;
    }
    if (type === 'input' || type === 'select') {
      const control = element(component.rows ? 'textarea' : type);
      if (component.rows) control.rows = component.rows;
      control.required = Boolean(component.required);
      if (control.required) required.add(component.id);
      control.oninput = refresh;
      control.name = component.id;
      const caption = element('label', label);
      caption.append(control);
      section.append(caption);
      inputs.set(component.id, { control, options: component.options });
      if (type === 'select') {
        for (const option of component.options) control.append(element('option', option.label));
      } else {
        control.placeholder = component.placeholder ?? '';
        const writes = calls.filter(call => call.receipt &&
          Object.values(call.inputArgs ?? {}).some(ref => ref.input === component.id));
        updates.push(() => { control.readOnly = writes.some(call => locked(call.id)); });
      }
      return section;
    }
    if (type === 'button') {
      const button = element('button', label);
      button.type = 'button';
      button.className = component.variant ?? 'primary';
      button.onclick = () => run(component.call);
      section.append(button);
      feedback(section, component.call, '正在处理…');
      const call = callsById.get(component.call);
      const args = Object.values(call.inputArgs ?? {});
      updates.push(() => {
        button.disabled = blocked(call) || args.some(ref => resolve(ref) === undefined);
      });
      return section;
    }
    if (label) section.append(element('h2', label));
    if (type === 'custom') {
      const view = mountCustomView(section, component, {
        componentScript: data.componentScript, onSelect: select, onFilter, onInput: setInput,
        onCall(id, report) {
          const call = callsById.get(id);
          if (!call) return report('工作台未声明调用「' + id + '」。');
          if (!blocked(call)) run(id);
        },
      });
      updates.push((rows, selected) => view.update(rows, selected?.key ?? null, {
        filterKeys: filters.filterKeys,
        baseRows: filters.baseRows.map(({ key, record }) => ({ key, record })),
        inputs: Object.fromEntries(Array.from(inputs, ([id, input]) => [id, inputValue(input)])),
        results: Object.fromEntries(Array.from(results, ([id, { error, ...result }]) => [
          id, { ...result, error: error && { message: error.message, code: error.code, result: error.result } },
        ])),
      }));
    } else if (children) {
      const layout = element(type === 'form' ? 'fieldset' : 'div');
      if (type === 'form' && label) layout.setAttribute('aria-label', label);
      layout.className = 'bench-' + type;
      layout.append(...children.map(render));
      section.append(layout);
    } else if (type === 'tabs') {
      const tabs = element('ui-tabs');
      const list = element('ui-tabs-list');
      list.setAttribute('aria-label', label ?? '工作台视图');
      tabs.append(list);
      component.tabs.forEach(({ label, content }, index) => {
        const tab = element('ui-tabs-tab');
        const panel = element('ui-tabs-panel');
        tab.setAttribute('value', index);
        panel.setAttribute('value', index);
        panel.setAttribute('keep-mounted', '');
        tab.append(element('button', label));
        list.append(tab);
        panel.append(render(content));
        tabs.append(panel);
      });
      section.append(tabs);
    } else if (type === 'list' || type === 'table') {
      collection = component;
      if (component.onSelect) selectionReads.add(component.onSelect);
      const showRows = recordsView(section, component, select, 'record-' + updates.length);
      updates.push((rows, selected) => showRows(rows, selected, !from || results.get(from)?.value !== undefined));
      if (component.onSelect) feedback(section, component.onSelect, '正在读取…');
    } else if (type === 'detail') {
      const message = element('p', from ? '等待返回结果' : '请选择一条记录');
      message.className = 'muted';
      const detail = element('dl');
      detail.className = 'bench-detail';
      section.append(message, detail);
      updates.push(() => {
        const record = displayRecord(section, from);
        message.hidden = record !== undefined;
        detail.replaceChildren();
        if (record === undefined) return;
        for (const field of fields) {
          const value = element('dd');
          value.append(fieldValue(record, field));
          detail.append(element('dt', field.label), value);
        }
      });
    } else {
      const text = element('span', value);
      text.className = 'bench-' + type;
      if (type === 'status') text.setAttribute('role', 'status');
      section.append(text);
      if (component.bind) {
        section.className = 'bench-bound';
        const { bind } = component;
        updates.push(() => {
          if (bind.selected !== undefined || selectionReads.has(bind.result ?? bind.submitted)) section.row = selected;
          text.textContent = display(resolve(bind));
        });
      }
      if (path !== undefined) updates.push(() => {
        const record = displayRecord(section, from);
        if (component.quote) section.quoteContext = bindings(component.quote);
        text.textContent = record === undefined ? '' : display(readPointer(record, path));
      });
    }
    return section;
  }

  container.append(render(preset));
  const frames = container.querySelectorAll('iframe');
  if (frames.length > 1) {
    const titles = Array.from(frames, frame => frame.title);
    frames.forEach((frame, index) => {
      const title = frame.title;
      if (!frame.parentElement.querySelector('h2') || titles.indexOf(title) !== titles.lastIndexOf(title)) {
        frame.title = title + ' ' + (index + 1);
      }
    });
  }
  return {
    update(visible, selectedKey, scope) {
      filters = scope;
      if (selected?.key !== selectedKey) {
        for (const id of selectionReads) results.delete(id);
      }
      rows = visible;
      selected = rows.find(row => row.key === selectedKey);
      refresh();
    },
  };
}
