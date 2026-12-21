import { invokeCall } from './invoke-call.js';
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

function listItem({ key, record }, fields, onSelect) {
  const item = element('button');
  item.type = 'button';
  item.dataset.key = key;
  const [title, ...meta] = fields.map(field => display(readPointer(record, field.path)));
  item.append(element('strong', title));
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
  radio.onchange = () => onSelect(key);
  row.insertCell().append(radio);
  for (const field of fields) row.insertCell().append(fieldValue(record, field));
  row.onclick = event => {
    if (!event.target.closest('a, input')) onSelect(key);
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

  let previous;
  return (rows, selected) => {
    if (rows !== previous) {
      previous = section.rows = rows;
      const item = type === 'table' ? tableRow : listItem;
      body.replaceChildren(...rows.map(row => item(row, fields, onSelect, group)));
      if (!rows.length) {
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
    }
  };
}

export function mountPreset(container, data, { onSelect, replaceRows, confirmCall }) {
  const { preset, calls = [] } = data;
  const updates = [];
  const inputs = new Map();
  const results = new Map();
  let rows, selected, collection;

  function refresh() {
    for (const update of updates) update(rows, selected);
  }

  function resolve(ref) {
    if (ref.input) return inputs.get(ref.input)();
    if (ref.submitted) return results.get(ref.submitted)?.inputs[ref.name];
    const value = readPointer(selected?.record, ref.selected);
    return value == null && 'fallback' in ref ? ref.fallback : value;
  }

  function bindings(refs) {
    return Object.fromEntries(Object.entries(refs).map(([name, ref]) => [name, resolve(ref)]));
  }

  async function run(id) {
    const call = calls.find(call => call.id === id);
    const request = { inputs: bindings(call.inputArgs ?? {}) };
    results.set(id, request);
    const listing = collection?.from === id;
    if (listing) replaceRows([]);
    else refresh();
    request.value = await invokeCall({ id, inputs: request.inputs }, confirmCall);
    if (results.get(id) !== request) return;
    if (listing) {
      const records = readPointer(request.value, collection.path ?? '');
      replaceRows(records.map((record, index) => ({ key: String(index), record, source: call.source })));
    } else refresh();
  }

  function render(component) {
    const { type, label, children, fields, path, value, from } = component;
    const section = element('section');
    section.dataset.component = type;
    if (type === 'search') {
      const input = element('input');
      input.type = 'search';
      input.name = component.id;
      input.setAttribute('aria-label', label);
      input.placeholder = component.placeholder ?? '';
      inputs.set(component.id, () => input.value.trim());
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
      return section;
    }
    if (type === 'input' || type === 'select') {
      const control = element(type);
      control.name = component.id;
      const caption = element('label', label);
      caption.append(control);
      section.append(caption);
      if (type === 'select') {
        for (const option of component.options) control.append(element('option', option.label));
        inputs.set(component.id, () => component.options[control.selectedIndex].value);
      } else {
        control.placeholder = component.placeholder ?? '';
        inputs.set(component.id, () => control.value);
      }
      return section;
    }
    if (type === 'button') {
      const button = element('button', label);
      button.type = 'button';
      button.className = 'primary';
      button.onclick = () => run(component.call);
      section.append(button);
      return section;
    }
    if (label) section.append(element('h2', label));
    if (children) {
      const layout = element('div');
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
      const select = key => {
        onSelect(key);
        if (component.onSelect) run(component.onSelect);
      };
      updates.push(recordsView(section, component, select, 'record-' + updates.length));
    } else if (type === 'detail') {
      const message = element('p', '请选择一条记录');
      message.className = 'muted';
      const detail = element('dl');
      detail.className = 'bench-detail';
      section.append(message, detail);
      updates.push((rows, selected) => {
        message.hidden = Boolean(selected);
        detail.replaceChildren();
        if (!selected) return;
        for (const field of fields) {
          const value = element('dd');
          value.append(fieldValue(selected.record, field));
          detail.append(element('dt', field.label), value);
        }
      });
    } else {
      const text = element('span', value);
      text.className = 'bench-' + type;
      if (type === 'status') text.setAttribute('role', 'status');
      section.append(text);
      if (path !== undefined) updates.push((rows, selected) => {
        const record = from ? results.get(from)?.value : selected?.record;
        if (component.quote) section.quoteContext = bindings(component.quote);
        text.textContent = record === undefined ? '' : display(readPointer(record, path));
      });
    }
    return section;
  }

  container.append(render(preset));
  return {
    update(visible, selectedKey) {
      if (selected?.key !== selectedKey && collection?.onSelect) results.delete(collection.onSelect);
      rows = visible;
      selected = rows.find(row => row.key === selectedKey);
      refresh();
    },
  };
}
