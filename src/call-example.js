const repository = { owner: 'YOUR-OWNER', repo: 'YOUR-REPO' };

export const callExample = {
  id: 'github-issue', title: '新建 GitHub Issue',
  calls: [
    { id: 'create', source: 'github', tool: 'issue_write', access: 'write',
      args: { ...repository, method: 'create' }, inputArgs: ['title', 'body'] },
    { id: 'comment', source: 'github', tool: 'add_issue_comment', access: 'write',
      args: repository, inputArgs: ['issue_number', 'body'] },
    { id: 'issue', source: 'github', tool: 'issue_read', access: 'read',
      args: { ...repository, method: 'get' }, inputArgs: ['issue_number'] },
  ],
  custom: {
    html: `<main>
  <fieldset>
    <h2>填写内容</h2>
    <label>标题<input id="title" required placeholder="简述问题"></label>
    <label>正文<textarea id="body" rows="4" placeholder="补充背景或复现步骤"></textarea></label>
    <label>评论（可选）<textarea id="comment" rows="2" placeholder="创建成功后单独确认"></textarea></label>
    <button class="primary">核对并创建</button>
    <button id="reset">清空草稿</button>
    <p role="status">草稿仅保留在当前页。每次写入前都需要确认。</p>
    <div role="alert"></div>
  </fieldset>
  <article>
    <h2 id="heading">草稿预览</h2>
    <strong id="subject"></strong>
    <p id="description"></p>
    <p id="note"></p>
    <div class="muted" id="url"></div>
  </article>
</main>`,
    css: `main { display: grid; grid-template-columns: 1fr 1fr; gap: calc(2 * var(--space)); }
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
label { display: grid; gap: var(--space); margin-bottom: calc(2 * var(--space)); }
input, textarea { width: 100%; min-width: 0; }
textarea { resize: vertical; }
article { min-width: 0; padding: 1rem; border: 1px solid var(--line); border-radius: var(--radius); }
article p { white-space: pre-wrap; }
#note:not(:empty) { padding-top: 1rem; border-top: 1px solid var(--line); }
@media (max-width: 42rem) { main { grid-template-columns: 1fr; } }`,
    js: String.raw`const find = selector => document.querySelector(selector);
const fields = find('fieldset');
const title = find('#title');
const body = find('#body');
const comment = find('#comment');
const submit = find('.primary');
const statusLine = find('[role=status]');
const heading = find('#heading');
const error = find('[role=alert]');
const reset = find('#reset');
let issue_number;
let retryRead = false;

fields.oninput = () => {
  if (!issue_number) {
    find('#subject').textContent = title.value;
    find('#description').textContent = body.value;
  }
  find('#note').textContent = comment.value.trim() ? '评论草稿 · ' + comment.value : '';
};
reset.onclick = () => {
  issue_number = undefined;
  retryRead = false;
  title.value = body.value = comment.value = '';
  title.readOnly = body.readOnly = comment.readOnly = false;
  submit.hidden = false;
  submit.textContent = '核对并创建';
  reset.textContent = '清空草稿';
  heading.textContent = '草稿预览';
  find('#url').textContent = error.textContent = '';
  statusLine.textContent = '草稿仅保留在当前页。每次写入前都需要确认。';
  fields.oninput();
  title.focus();
};
submit.onclick = async () => {
  if (!title.reportValidity()) return;
  const note = comment.value;
  let step = '创建 Issue';
  if (issue_number && !retryRead && !note.trim()) return comment.focus();
  fields.disabled = true;
  error.textContent = '';
  try {
    if (!issue_number) {
      statusLine.textContent = '等待确认创建…';
      const receipt = await bench.call('create', { title: title.value, body: body.value });
      const created = receipt?.issue ?? receipt;
      const number = created?.number ?? Number(created?.url?.match(/\/issues\/(\d+)$/)?.[1]);
      if (!Number.isInteger(number) || number < 1) {
        submit.hidden = true;
        throw new Error('无法从回执确定 Issue 编号，请先到 GitHub 核对。');
      }
      issue_number = number;
      heading.textContent = '已创建 #' + issue_number;
      find('#url').textContent = created.url ?? '';
      title.readOnly = body.readOnly = true;
      submit.textContent = '核对评论';
      reset.textContent = '新建另一条';
    }
    if (!retryRead && note.trim()) {
      step = '添加评论';
      statusLine.textContent = '等待确认评论…';
      const reply = await bench.call('comment', { issue_number, body: note });
      find('#note').textContent = (reply?.id || reply?.url ? '已提交评论' : '请到 GitHub 核对评论') + ' · ' + note;
    }
    step = '读取详情';
    retryRead = true;
    comment.readOnly = true;
    statusLine.textContent = '正在读取 GitHub 详情…';
    const issue = await bench.call('issue', { issue_number });
    heading.textContent = '#' + issue.number + ' · ' + issue.comments + ' 条评论';
    find('#subject').textContent = issue.title;
    find('#description').textContent = issue.body;
    statusLine.textContent = '已从 GitHub 读取详情。';
    retryRead = false;
    submit.hidden = comment.readOnly = !!note.trim();
    submit.textContent = '核对评论';
  } catch (e) {
    statusLine.textContent = '';
    if (e.code === 'cancelled') {
      statusLine.textContent = issue_number ? '已取消评论，草稿仍可编辑。' : '已取消创建，草稿仍可编辑。';
    } else {
      if (retryRead) submit.textContent = '重试读取详情';
      if (e.code === 'no-reply') submit.hidden = true;
      error.textContent = step + ' · ' + e.message;
    }
  } finally {
    fields.disabled = false;
  }
};`,
  },
};
