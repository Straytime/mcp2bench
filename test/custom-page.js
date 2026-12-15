import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';

export async function openCustomPage(t, url) {
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const { window } = new JSDOM(await page.text(), {
    url, runScripts: 'dangerously', virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      window.MessageChannel = MessageChannel;
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    },
  });
  t.after(() => window.close());
  const { document } = window;
  return { document, custom: loadCustomFrame(t, document) };
}

export function loadCustomFrame(t, document) {
  const window = document.defaultView;
  const frame = document.querySelector('iframe');
  assert.ok(frame, 'an isolated custom view');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  // JSDOM does not load srcdoc or transfer MessagePorts. Run both documents
  // with the browser's message boundary supplied by a real MessageChannel.
  const child = frame.contentWindow;
  child.postMessage = (data, origin, ports) => {
    for (const port of ports) t.after(() => port.close());
    child.dispatchEvent(new child.MessageEvent('message', { source: window, data, ports }));
  };
  child.document.open();
  child.document.write(frame.srcdoc);
  child.document.close();
  return child.document;
}
