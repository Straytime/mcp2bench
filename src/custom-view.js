import framePage from './custom-frame.html';
import { missingReceipt } from './records.js';

function checkNumbers(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('请输入有效数字。');
  if (value && typeof value === 'object') Object.values(value).forEach(checkNumbers);
}

export function mountCustomView(container, custom, { onSelect, onAction, onQuote, confirmCall }) {
  const frame = document.createElement('iframe');
  frame.title = '自定义视图';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = framePage;
  const error = document.createElement('p');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const reconnect = document.createElement('a');
  reconnect.textContent = '重新连接来源';
  reconnect.target = '_blank';
  const { port1, port2 } = new MessageChannel();
  let visible = [];
  port1.onmessage = async ({ data, ports }) => {
    if (data.type === 'error') {
      error.textContent = '自定义视图出错。' + data.message;
      error.hidden = false;
    }
    if (data.type === 'quote') onQuote(data.text, data.context);
    if (data.type === 'select' && (data.key === null || visible.some(row => row.key === data.key))) {
      onSelect(data.key);
    }
    if (data.type === 'action') onAction(data.id, data.inputs);
    if (data.type === 'read' || data.type === 'call') {
      const [reply] = ports;
      reconnect.remove();
      let review;
      try {
        if (data.type === 'call') {
          checkNumbers(data.inputs);
          review = await confirmCall(data.id, data.inputs);
        }
        const response = await fetch(location.pathname + '/' + data.type, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: data.id, inputs: data.inputs, raw: data.raw, review }),
        });
        const result = await response.json();
        if (!response.ok) {
          if (result.reconnectUrl) {
            reconnect.href = result.reconnectUrl;
            frame.before(reconnect);
          }
          reply.postMessage({ error: result.message, code: result.code, result: result.result });
          return;
        }
        reply.postMessage({ value: result });
      } catch (error) {
        const problem = review ? missingReceipt() : error;
        reply.postMessage({ error: problem.message, code: problem.code ?? 'failed' });
      }
    }
  };
  const css = document.querySelector('#bench-style').textContent;
  frame.addEventListener('load', () => {
    frame.contentWindow.postMessage({ custom, css }, '*', [port2]);
  }, { once: true });
  container.replaceChildren(error, frame);
  return {
    update(rows, selectedKey) {
      visible = rows.map(({ key, record }) => ({ key, record }));
      port1.postMessage({ rows: visible, selectedKey });
    },
  };
}
