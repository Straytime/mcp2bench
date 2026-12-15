import { mountDraft } from './draft.js';

export function mountComposer(data) {
  const form = document.querySelector('#ask');
  const draft = mountDraft(data, refresh);
  const submit = form.querySelector('[type=submit]');
  const status = form.querySelector('#ask-status');
  const manual = form.querySelector('#manual-copy');
  const hint = status.textContent;

  function refresh() {
    submit.disabled = !draft.valid();
    manual.hidden = true;
    status.textContent = hint;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!draft.valid()) return;
    submit.disabled = true;
    draft.setBusy(true);
    try {
      await copyMessage(await draft.prepareMessage());
    } catch (error) {
      status.textContent = error.message;
    } finally {
      draft.setBusy(false);
      submit.disabled = !draft.valid();
    }
  });

  async function copyMessage(message) {
    try {
      await navigator.clipboard.writeText(message);
      manual.hidden = true;
      status.textContent = '已复制，请粘贴到目标对话。';
    } catch {
      status.textContent = '无法写入剪贴板，请手动复制下方内容并粘贴。';
      manual.value = message;
      manual.hidden = false;
      manual.focus();
      manual.select();
    }
  }
}
