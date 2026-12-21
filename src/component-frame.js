import { micromark } from 'micromark';

window.setupComponent = port => {
  window.bench.markdown = text => micromark(text);
  document.querySelector('style').textContent = 'body { display: flow-root; overflow-wrap: anywhere; }';
  if (window.ResizeObserver) new ResizeObserver(() => {
    port.postMessage({ type: 'height', height: Math.ceil(document.body.getBoundingClientRect().height) });
  }).observe(document.body);
};
