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
      previous = rows;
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

export function mountPreset(container, preset, { onSelect }) {
  const updates = [];

  function render(component) {
    const { type, label, children, fields, path, value } = component;
    const section = element('section');
    section.dataset.component = type;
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
      updates.push(recordsView(section, component, onSelect, 'record-' + updates.length));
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
        text.textContent = selected ? display(readPointer(selected.record, path)) : '';
      });
    }
    return section;
  }

  container.append(render(preset));
  return {
    update(rows, selectedKey) {
      const selected = rows.find(row => row.key === selectedKey);
      for (const update of updates) update(rows, selected);
    },
  };
}
