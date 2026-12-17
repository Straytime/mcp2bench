import framePage from './custom-frame.html';

export function mountCustomView(container, custom, { onSelect, onAction, onQuote }) {
  const frame = document.createElement('iframe');
  frame.title = '自定义视图';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = framePage;
  const error = document.createElement('p');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const { port1, port2 } = new MessageChannel();
  let visible = [];
  port1.onmessage = ({ data }) => {
    if (data.type === 'error') {
      error.textContent = '自定义视图出错。' + data.message;
      error.hidden = false;
    }
    if (data.type === 'quote') onQuote(data.text, data.context);
    if (data.type === 'select' && (data.key === null || visible.some(row => row.key === data.key))) {
      onSelect(data.key);
    }
    if (data.type === 'action') onAction(data.id, data.inputs);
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
