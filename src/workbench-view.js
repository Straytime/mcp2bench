import { App } from '@modelcontextprotocol/ext-apps';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';

const app = new App({ name: 'MCP2bench', version: '0.1.0' });
const view = document.querySelector('#workbench');
const standalone = document.querySelector('#standalone');
const filterBar = document.querySelector('#filters');
const heading = document.querySelector('thead tr');
const body = document.querySelector('tbody');
const form = document.querySelector('#ask');
const question = document.querySelector('#question');
const send = form.querySelector('button[type=submit]');
const selection = document.querySelector('#selection');
const clearSelection = document.querySelector('#clear-selection');
const status = document.querySelector('#status');

let table;
let selected;
let hasRowContext = false;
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
  selected = undefined;
  view.querySelector('h1').textContent = table.title;
  standalone.href = table.url;
  const labels = table.columns.map(({ label }) => label);
  const columns = table.canAsk ? ['选择', ...labels] : labels;
  heading.replaceChildren(...columns.map(label => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    return cell;
  }));
  filters = table.filters.map((label, index) => {
    const select = document.createElement('select');
    select.add(new Option('全部', ''));
    const values = table.rows.map(row => row.filterValues[index]);
    for (const value of [...new Set(values)].filter(value => typeof value === 'string' && value).sort()) {
      select.add(new Option(value, value));
    }
    const field = document.createElement('label');
    field.append(`${label} `, select);
    select.addEventListener('change', renderRows);
    return select;
  });
  filterBar.replaceChildren(...filters.map(select => select.parentElement));
  selection.parentElement.hidden = !table.canAsk;
  view.hidden = false;
  status.textContent = '';
  renderRows();
};

function renderRows() {
  const rows = table.rows.filter(row => filters.every(({ value }, index) => !value || row.filterValues[index] === value));
  if (!rows.includes(selected)) selected = undefined;
  body.replaceChildren();
  for (const row of rows) {
    const line = body.insertRow();
    if (table.canAsk) {
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'record';
      radio.setAttribute('aria-label', `选择 ${row.key}`);
      radio.checked = selected === row;
      radio.addEventListener('change', () => {
        selected = row;
        status.textContent = '';
        showSelection();
      });
      line.insertCell().append(radio);
    }
    row.cells.forEach((value, index) => {
      const cell = line.insertCell();
      const label = value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
      const url = row.links[index];
      if (url && table.columns[index].type === 'link') {
        const link = document.createElement('a');
        link.href = url;
        link.textContent = label;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        cell.append(link);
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

function showSelection() {
  selection.value = selected?.key ?? '未选中记录';
  clearSelection.hidden = !selected;
  clearSelection.disabled = sending;
  send.disabled = sending || !question.value.trim();
}

function setSending(value) {
  sending = value;
  question.readOnly = value;
  for (const control of [...filters, ...body.querySelectorAll('input')]) control.disabled = value;
  showSelection();
}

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

clearSelection.addEventListener('click', () => {
  selected = undefined;
  body.querySelector('input:checked').checked = false;
  status.textContent = '';
  showSelection();
});

question.addEventListener('input', showSelection);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;

  const prompt = question.value;
  setSending(true);
  status.textContent = '正在发送…';
  try {
    let text = prompt;
    if (selected) {
      const links = [...new Set(selected.links.filter(url => url && url !== selected.key))];
      const reference = { workbench: table.id, rowKey: selected.key, source: selected.source, ...(links.length && { links }) };
      const context = `工作台选区（记录引用）：${JSON.stringify(reference)}`;
      text = `${prompt}\n\n${context}`;
      if (app.getHostCapabilities()?.updateModelContext) {
        const update = await app.updateModelContext({ content: [{ type: 'text', text: context }] }).catch(() => null);
        if (update && !update.isError) {
          hasRowContext = true;
          text = prompt;
        }
      }
    } else if (hasRowContext) {
      const update = await app.updateModelContext({ content: [] });
      if (update.isError) throw new Error();
      hasRowContext = false;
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
