import framePage from './custom-frame.html';
import { invokeCall } from './invoke-call.js';

export function mountCustomView(container, custom, {
  onSelect, onFilter, onInput, onCall, onAction, onQuote, confirmCall, componentScript,
}) {
  const component = custom.type === 'custom';
  const frame = document.createElement('iframe');
  frame.title = component ? custom.label ?? '自定义组件' : '自定义视图';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = component ? framePage.replace('</head>', () => componentScript + '</head>') : framePage;
  const error = document.createElement('p');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const reconnect = document.createElement('a');
  reconnect.textContent = '重新连接来源';
  reconnect.target = '_blank';
  const { port1, port2 } = new MessageChannel();
  let visible = [];
  function report(message) {
    error.textContent = frame.title + '出错。' + message;
    error.hidden = false;
  }
  port1.onmessage = async ({ data, ports }) => {
    if (data.type === 'error') report(data.message);
    if (data.type === 'select' && (data.key === null || visible.some(row => row.key === data.key))) {
      onSelect(data.key);
    }
    if (component) {
      if (data.type === 'height') frame.style.height = data.height + 'px';
      if (data.type === 'run') onCall(data.id, report);
      if (data.type === 'input') onInput(data.id, data.value);
      if (data.type === 'filter' && (data.keys === null || Array.isArray(data.keys))) onFilter(data.keys);
      return;
    }
    if (data.type === 'quote') onQuote(data.text, data.context);
    if (data.type === 'action') onAction(data.id, data.inputs);
    if (data.type === 'read' || data.type === 'call') {
      const [reply] = ports;
      reconnect.remove();
      try {
        reply.postMessage({ value: await invokeCall(data, confirmCall) });
      } catch (error) {
        if (error.reconnectUrl) {
          reconnect.href = error.reconnectUrl;
          frame.before(reconnect);
        }
        reply.postMessage({ error: error.message, code: error.code ?? 'failed', result: error.result });
      }
    }
  };
  const css = document.querySelector('#bench-style').textContent;
  if (component) frame.inspect = message => new Promise(resolve => {
    const { port1: reply, port2: transfer } = new MessageChannel();
    reply.onmessage = ({ data }) => {
      reply.close();
      resolve(data);
    };
    port1.postMessage(message, [transfer]);
  });
  frame.addEventListener('load', () => {
    frame.contentWindow.postMessage({ custom, css }, '*', [port2]);
  }, { once: true });
  container.append(error, frame);
  return {
    update(rows, selectedKey, state) {
      visible = rows.map(({ key, record }) => ({ key, record }));
      port1.postMessage({ rows: visible, selectedKey, ...state });
    },
  };
}
