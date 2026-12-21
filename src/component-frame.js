import { micromark } from 'micromark';
import { snapdom } from '@zumer/snapdom';

function elementText(x, y) {
  const hit = document.elementFromPoint(x, y);
  const element = hit?.closest('button, input, textarea, select') ?? hit;
  if (!element) return;
  const label = element.getAttribute('aria-label');
  if (element.matches('input:not([type=password]), textarea, select')) {
    let value = element.selectedOptions?.[0]?.textContent ?? element.value;
    if (element.type === 'checkbox' || element.type === 'radio') value = element.checked ? '已选中' : '未选中';
    return [label, value].filter(Boolean).join(' · ');
  }
  return label || (element.innerText ?? element.textContent);
}

window.setupComponent = port => {
  port.addEventListener('message', async event => {
    const [reply] = event.ports;
    if (!reply) return;
    // An inspection request has a reply port and must not replace subscribed state.
    event.stopImmediatePropagation();
    const { type, x, y } = event.data;
    try {
      if (type === 'quote') return reply.postMessage(getSelection().toString());
      if (type === 'point') return reply.postMessage(elementText(x, y));
      const canvas = await snapdom.toCanvas(document.documentElement, {
        clip: { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight },
        embedFonts: false, dpr: 1, outerShadows: false,
      });
      const bitmap = await createImageBitmap(canvas);
      reply.postMessage(bitmap, [bitmap]);
    } catch {
      reply.postMessage(null);
    }
  });
  window.bench.markdown = text => micromark(text);
  document.querySelector('style').textContent = 'body { display: flow-root; overflow-wrap: anywhere; }';
  if (window.ResizeObserver) new ResizeObserver(() => {
    port.postMessage({ type: 'height', height: Math.ceil(document.body.getBoundingClientRect().height) });
  }).observe(document.body);
};
