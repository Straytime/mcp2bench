import { snapdom } from '@zumer/snapdom';
import { announce } from './notice.js';

function bounds(content, start, end) {
  const box = content.getBoundingClientRect();
  const composer = document.querySelector('#ask').getBoundingClientRect();
  const x = Math.ceil(Math.max(0, box.left, Math.min(start.clientX, end.clientX)));
  const y = Math.ceil(Math.max(0, box.top, Math.min(start.clientY, end.clientY)));
  const right = Math.floor(Math.min(innerWidth, box.right, Math.max(start.clientX, end.clientX)));
  const bottom = Math.floor(Math.min(innerHeight, box.bottom, composer.top || innerHeight, Math.max(start.clientY, end.clientY)));
  return { x, y, width: right - x, height: bottom - y };
}

export function mountCrop(content, hint, select, onChange) {
  const outline = document.querySelector('#drag-outline');
  let drag;

  function stop() {
    drag = null;
    outline.hidden = true;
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

  content.addEventListener('pointermove', event => {
    if (!moving(event)) return;
    const { x, y, width, height } = bounds(content, drag, event);
    outline.hidden = width <= 0 || height <= 0;
    Object.assign(outline.style, {
      left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`,
    });
  });
  content.addEventListener('lostpointercapture', event => {
    if (moving(event)) stop();
  });
  content.addEventListener('pointerup', async event => {
    if (!moving(event)) return;
    const { x, y, width, height } = bounds(content, drag, event);
    if (width <= 0 || height <= 0) return stop();

    const custom = content.querySelector('#custom')?.getBoundingClientRect();
    if (custom && x < custom.right && x + width > custom.left && y < custom.bottom && y + height > custom.top) {
      announce(hint, '自定义视图无法截图，原稿已保留。请用「点选元素」标注整个视图。', 'alert');
      return stop();
    }

    const current = drag;
    current.capturing = true;
    outline.hidden = true;
    announce(hint, '正在生成预览…');
    try {
      const capture = await snapdom(content, {
        clip: { x: x + scrollX, y: y + scrollY, width, height },
        exclude: 'iframe', embedFonts: false, backgroundColor: '#f6f8f7', dpr: 1, outerShadows: false,
      });
      const canvas = await capture.toCanvas();
      if (drag !== current) return;
      const png = canvas.toDataURL('image/png').split(',')[1];
      select({ png }, `框选区域 · ${width} × ${height}`);
      announce(hint, '拖动可重新框选，按 Esc 退出标注。');
    } catch {
      if (drag === current) announce(hint, '无法生成预览，请重新框选。', 'alert');
    } finally {
      if (drag === current) stop();
    }
  });

  return { start, stop, active: () => Boolean(drag) };
}
