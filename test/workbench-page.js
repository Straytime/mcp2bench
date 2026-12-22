import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';

export async function openWorkbenchPage(t, url) {
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const { window } = new JSDOM(await page.text(), {
    url, pretendToBeVisual: true, runScripts: 'dangerously', virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      window.MessageChannel = MessageChannel;
      window.fetch = (resource, options) => fetch(new URL(resource, url), {
        ...options, headers: { Origin: window.location.origin, ...options?.headers },
      });
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    },
  });
  t.after(() => window.close());
  const { document } = window;
  const customs = Array.from(document.querySelectorAll('iframe'), frame => loadCustomFrame(t, frame));
  const [custom] = customs;
  async function confirmCall(id, inputs, options) {
    const receipt = custom.defaultView.bench.call(id, inputs, options);
    await t.waitFor(() => assert.ok(document.querySelector('dialog[open]')));
    document.querySelector('dialog [type=submit]').click();
    return receipt;
  }
  return { document, custom, customs, confirmCall };
}

function loadCustomFrame(t, frame) {
  const window = frame.ownerDocument.defaultView;
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  // JSDOM does not load srcdoc or transfer MessagePorts. Run both documents
  // with the browser's message boundary supplied by a real MessageChannel.
  const child = frame.contentWindow;
  child.MessageChannel = MessageChannel;
  child.postMessage = (data, origin, ports) => {
    for (const port of ports) t.after(() => port.close());
    // Browser extensions can post messages before the parent transfers the channel.
    child.dispatchEvent(new child.MessageEvent('message', { source: window, data: {} }));
    child.dispatchEvent(new child.MessageEvent('message', { source: window, data, ports }));
  };
  child.document.open();
  child.document.write(frame.srcdoc);
  child.document.close();
  return child.document;
}
