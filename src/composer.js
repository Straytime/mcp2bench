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
      status.textContent = hint;
    }
    url.searchParams.delete('_codex');
    history.replaceState(null, '', url);
  }

  const draft = mountDraft(data, refresh);
  function setBusy(busy) {
    draft.setBusy(busy);
    submit.disabled = busy || !draft.valid();
    if (copy) copy.disabled = submit.disabled;
  }

  function refresh() {
    setBusy(false);
    manual.hidden = true;
    status.textContent = hint;
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!submit.disabled) deliver(Boolean(handoff));
  });
  copy?.addEventListener('click', () => deliver(false));

  async function deliver(send) {
    setBusy(true);
    manual.hidden = true;
    try {
      const message = await draft.prepareMessage();
      if (!send) return await copyMessage(message);
      status.textContent = '正在发送…';
      const response = await fetch(`/workbenches/${data.id}/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handoff, message }),
      }).catch(() => null);
      if (response?.ok) {
        draft.clear();
        status.textContent = 'Codex 已受理，请到原对话查看回复。';
      } else if (response?.status === 410) {
        handoff = null;
        target.remove();
        copy.remove();
        submit.textContent = '复制问题';
        hint = expired;
        status.textContent = hint;
      } else if (response?.status === 503) {
        status.textContent = '无法启动 Codex 命令，问题未发送。请复制后粘贴到原对话。';
      } else {
        status.textContent = '无法确认 Codex 是否受理。请先到原对话核对，再决定是否复制或重试。';
      }
    } catch (error) {
      status.textContent = error.message;
    } finally {
      setBusy(false);
    }
  }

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

function mountDraft({ id }, onChange) {
  const question = document.querySelector('#question');
  question.addEventListener('input', onChange);
  return {
    valid: () => Boolean(question.value.trim()),
    prepareMessage: () => `工作台：${id}\n\n${question.value}`,
    clear() { question.value = ''; },
    setBusy(busy) { question.readOnly = busy; },
  };
}
