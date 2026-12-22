import { snapdom } from '@zumer/snapdom';
import { announce } from './notice.js';

function bounds(content, start, end) {
  const box = content.getBoundingClientRect();
  const composer = document.querySelector('#ask').getBoundingClientRect();
  const controls = document.querySelector('#annotation-controls').getBoundingClientRect();
  const x = Math.ceil(Math.max(0, box.left, Math.min(start.clientX, end.clientX)));
  const y = Math.ceil(Math.max(0, box.top, controls.bottom, Math.min(start.clientY, end.clientY)));
  const right = Math.floor(Math.min(innerWidth, box.right, Math.max(start.clientX, end.clientX)));
  const bottom = Math.floor(Math.min(innerHeight, box.bottom, composer.top || innerHeight, Math.max(start.clientY, end.clientY)));
  return { x, y, width: right - x, height: bottom - y };
}

export function mountCrop(content, hint, point, select, onChange) {
  const outline = document.querySelector('#drag-outline');
  let drag;

  function stop() {
    drag = null;
    outline.hidden = true;
    content.removeAttribute('data-cropping');
    onChange();
  }

  function start(event) {
    if (drag || event.button !== 0) return;
    event.preventDefault();
    content.setPointerCapture(event.pointerId);
    drag = event;
    onChange();
  }

  function moving(event) {
    return drag && event.pointerId === drag.pointerId && !drag.capturing;
  }

  function isTap(event) {
    return Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 4;
  }

  content.addEventListener('pointermove', event => {
    if (!moving(event)) return;
    const { x, y, width, height } = bounds(content, drag, event);
    outline.hidden = isTap(event) || width <= 0 || height <= 0;
    Object.assign(outline.style, {
      left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`,
    });
  });
  content.addEventListener('lostpointercapture', event => {
    if (moving(event)) stop();
  });
  content.addEventListener('pointerup', async event => {
    if (!moving(event)) return;
    if (isTap(event)) {
      // The captured release targets the container. Inspect the original element.
      const press = drag;
      stop();
      return point(press);
    }
    const { x, y, width, height } = bounds(content, drag, event);
    if (width <= 0 || height <= 0) return stop();

    // Rendering the preview can scroll the page. Measure everything at release.
    const clip = { x: x + scrollX, y: y + scrollY, width, height };
    const intersects = box => box.width && box.height &&
      x < box.right && x + width > box.left && y < box.bottom && y + height > box.top;
    const custom = content.querySelector('#custom')?.getBoundingClientRect();
    if (custom && intersects(custom)) {
      announce(hint, '自定义视图无法截图，原稿已保留。请点选整个视图。', 'alert');
      return stop();
    }

    const layers = [];
    for (const frame of content.querySelectorAll('[data-component=custom] iframe')) {
      const box = frame.getBoundingClientRect();
      if (intersects(box)) layers.push({ frame, left: Math.round(box.left - x), top: Math.round(box.top - y) });
    }
    const current = drag;
    current.capturing = true;
    outline.hidden = true;
    content.setAttribute('data-cropping', '');
    try {
      const capture = await snapdom(content, {
        clip, exclude: 'iframe, .row-picker, #annotate-quote',
        backgroundColor: getComputedStyle(content).getPropertyValue('--surface').trim(),
        embedFonts: false, dpr: 1, outerShadows: false,
      });
      const canvas = await capture.toCanvas();
      for (const { frame, left, top } of layers) {
        const bitmap = await frame.inspect({ type: 'crop' });
        if (!bitmap) throw new Error('组件截图失败');
        canvas.getContext('2d').drawImage(bitmap, left, top);
        bitmap.close();
      }
      if (drag !== current) return;
      const png = canvas.toDataURL('image/png').split(',')[1];
      select({ png }, `框选区域 · ${width} × ${height}`);
    } catch {
      if (drag === current) announce(hint, '无法生成预览，原稿已保留。请重新框选。', 'alert');
    } finally {
      if (drag === current) stop();
    }
  });

  return { start, stop, active: () => Boolean(drag) };
}
