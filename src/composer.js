import { mountDraft } from './draft.js';
import { announce } from './notice.js';

export function mountComposer(data) {
  const form = document.querySelector('#ask');
  const submit = form.querySelector('[type=submit]');
  const copy = form.querySelector('#copy-question');
  const status = form.querySelector('#ask-status');
  const manual = form.querySelector('#manual-copy');
  const expired = '本次协作链接已失效，请复制后粘贴到目标对话。';
  let hint = status.textContent;
  const url = new URL(location.href);
  const target = form.querySelector('#ask-target');
  let handoff = target && url.searchParams.get('_codex');
  if (url.searchParams.has('_codex')) {
    if (!target) {
      hint = expired;
      announce(status, hint, 'alert');
    }
    url.searchParams.delete('_codex');
    history.replaceState(null, '', url);
  }

  const draft = mountDraft(data, refresh);
  const excerpt = form.querySelector('#annotate-quote');
  excerpt?.addEventListener('mousedown', event => event.preventDefault());
  excerpt?.addEventListener('click', async () => {
    const frame = document.activeElement;
    if (frame?.inspect) {
      const text = await frame.inspect({ type: 'quote' });
      if (text?.trim()) return draft.quote(text, { title: frame.title });
    } else {
      const selection = document.getSelection();
      const section = selection.anchorNode?.parentElement?.closest('[data-component]');
      if (section?.contains(selection.focusNode) && selection.toString().trim()) {
        return draft.quote(selection.toString(), section.quoteContext ?? { title: section.querySelector(':scope > h2')?.textContent });
      }
    }
    announce(status, '请先在工作台中选中要摘录的文字。', 'alert');
  });

  function setBusy(busy) {
    draft.setBusy(busy);
    if (excerpt) excerpt.disabled = busy;
    submit.disabled = busy || !draft.valid();
    if (copy) copy.disabled = submit.disabled;
  }

  function refresh() {
    setBusy(false);
    manual.hidden = true;
    announce(status, hint);
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!submit.disabled) deliver(Boolean(handoff));
  });
  copy?.addEventListener('click', () => deliver(false));

  return {
    quote(text, context) {
      if (typeof text !== 'string' || !text.trim()) {
        announce(status, '请先在自定义视图中选中要引用的文字。', 'alert');
        return;
      }
      draft.quote(text, context);
    },
  };

  async function deliver(send) {
    setBusy(true);
    manual.hidden = true;
    try {
      const message = await draft.prepareMessage();
      if (!send) return await copyMessage(message);
      announce(status, '正在发送…');
      const response = await fetch(`/workbenches/${data.id}/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handoff, message }),
      }).catch(() => null);
      if (response?.ok) {
        draft.clear();
        announce(status, 'Codex 已受理，请到原对话查看回复。');
      } else if (response?.status === 410) {
        handoff = null;
        target.remove();
        copy.remove();
        submit.textContent = '复制问题';
        hint = expired;
        announce(status, hint, 'alert');
      } else if (response?.status === 503) {
        announce(status, '无法启动 Codex 命令，问题未发送。请复制后粘贴到原对话。', 'alert');
      } else {
        announce(status, '无法确认 Codex 是否受理。请先到原对话核对，再决定是否复制或重试。', 'alert');
      }
    } catch (error) {
      announce(status, error.message, 'alert');
    } finally {
      setBusy(false);
    }
  }

  async function copyMessage(message) {
    try {
      await navigator.clipboard.writeText(message);
      manual.hidden = true;
      announce(status, '已复制，请粘贴到目标对话。');
    } catch {
      announce(status, '无法写入剪贴板，请手动复制下方内容并粘贴。', 'alert');
      manual.value = message;
      manual.hidden = false;
      manual.focus();
      manual.select();
    }
  }
}
