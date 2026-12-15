export function mountComposer({ id }) {
  const form = document.querySelector('#ask');
  const question = form.querySelector('#question');
  const submit = form.querySelector('[type=submit]');
  const status = form.querySelector('#ask-status');
  const manual = form.querySelector('#manual-copy');
  const hint = status.textContent;

  function prepareMessage() {
    if (!question.value.trim()) return;
    return `工作台：${id}\n\n${question.value}`;
  }

  question.addEventListener('input', () => {
    submit.disabled = !prepareMessage();
    manual.hidden = true;
    status.textContent = hint;
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const message = prepareMessage();
    if (message) copyMessage(message);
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
