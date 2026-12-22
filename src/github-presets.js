const repository = { owner: 'YOUR-OWNER', repo: 'YOUR-REPO' };
const create = {
  id: 'create', source: 'github', tool: 'issue_write', access: 'write',
  args: { ...repository, method: 'create' },
  receipt: {
    paths: ['/number', '/issue/number', { path: '/url', numberAfter: 'issues' }, { path: '/issue/url', numberAfter: 'issues' }],
    as: 'positiveInteger', label: '查看 Issue', linkPrefix: 'https://github.com/YOUR-OWNER/YOUR-REPO/issues/',
    missing: '无法从回执确定 Issue 编号，请先到 GitHub 核对。',
  },
};

const issueNumber = { receipt: 'create' };
const read = {
  id: 'issue', source: 'github', tool: 'issue_read', access: 'read',
  args: { ...repository, method: 'get' }, inputArgs: { issue_number: issueNumber },
};
const readBack = [
  { type: 'button', label: '读取 Issue 详情', variant: 'secondary', call: 'issue' },
  { type: 'detail', label: '上次读取的 GitHub 详情', from: 'issue', fields: [
    { label: '标题', path: '/title' },
    { label: '正文', path: '/body' },
    { label: '评论数', path: '/comments' },
    { label: '链接', path: '/html_url', type: 'link' },
  ] },
];

const issueForm = bodyPreview => ({
  id: 'github-issue-form', title: '新建 GitHub Issue',
  calls: [
    { ...create, inputArgs: { title: { input: 'title' }, body: { input: 'body' } } },
    {
      id: 'comment', source: 'github', tool: 'add_issue_comment', access: 'write',
      args: repository, inputArgs: { issue_number: issueNumber, body: { input: 'comment' } },
      receipt: { paths: ['/id', '/url', '/html_url'], label: '已收到评论回执', missing: '无法确认评论，请先到 GitHub 核对。' },
    },
    read,
  ],
  preset: { type: 'grid', children: [
    { type: 'form', label: '填写内容', children: [
      { type: 'input', id: 'title', label: '标题（必填）', required: true, placeholder: '简述问题' },
      { type: 'input', id: 'body', label: '正文', rows: 5, placeholder: '补充背景或复现步骤' },
      { type: 'input', id: 'comment', label: '评论（可选）', rows: 2, required: true, placeholder: '创建后单独确认发送' },
    ] },
    { type: 'stack', label: '草稿预览', children: [
      { type: 'text', label: '标题', bind: { input: 'title' } },
      bodyPreview,
      { type: 'text', label: '评论草稿', bind: { input: 'comment' } },
      { type: 'button', label: '核对并创建 Issue', call: 'create' },
      { type: 'button', label: '核对并添加评论', variant: 'secondary', call: 'comment' },
      ...readBack,
    ] },
  ] },
});

export const issuePreset = issueForm({ type: 'text', label: '正文', bind: { input: 'body' } });

export const markdownPreset = issueForm({
  type: 'custom', label: '正文 · Markdown', html: '<article></article>',
  css: `article { border: 1px solid var(--line); border-radius: var(--radius); padding: 1rem; }
article:empty::before { content: '输入正文后，这里会显示排版效果。'; color: var(--muted); font-size: .875rem; }
article > :first-child { margin-top: 0; }
article > :last-child { margin-bottom: 0; }
h1, h2 { font-size: 1.25rem; padding-bottom: .35rem; border-bottom: 1px solid var(--line); }
ul, ol { padding-left: 1.5rem; }
blockquote { margin-inline: 0; border-left: 3px solid var(--accent); padding-left: .75rem; color: var(--muted); }
pre, code { background: var(--subtle); border-radius: 4px; }
code { padding: .1em .25em; }
pre { padding: .75rem; white-space: pre-wrap; }`,
  js: `const preview = document.querySelector('article');
preview.onclick = event => event.preventDefault();
bench.subscribe(({ inputs }) => {
  preview.innerHTML = bench.markdown(inputs.body);
});`,
});

export const buildPreset = {
  id: 'github-builds', title: 'GitHub 失败构建排查',
  query: {
    source: 'github', tool: 'actions_list',
    args: {
      method: 'list_workflow_runs', owner: 'openai', repo: 'codex', resource_id: 'blocking-ci.yml',
      perPage: 30, workflow_runs_filter: { status: 'completed' },
    },
    resultPath: '/workflow_runs', where: { path: '/conclusion', equals: 'failure' },
  },
  rowKey: '/id',
  filters: [
    { id: 'branch', label: '分支', path: '/head_branch' },
    { id: 'event', label: '事件', path: '/event' },
  ],
  calls: [
    { ...create, inputArgs: { title: { selected: '/display_title' }, body: { selected: '/html_url' } } },
    read,
  ],
  preset: { type: 'split', children: [
    { type: 'list', label: '失败构建', fields: [
      { label: '标题', path: '/display_title' },
      { label: '编号', path: '/run_number' },
      { label: '分支', path: '/head_branch' },
    ] },
    { type: 'stack', children: [
      { type: 'detail', label: '构建详情', fields: [
        { label: '标题', path: '/display_title' },
        { label: '结果', path: '/conclusion' },
        { label: '分支', path: '/head_branch' },
        { label: '事件', path: '/event' },
        { label: '来源', path: '/html_url', type: 'link' },
      ] },
      { type: 'button', label: '核对并创建 Issue', call: 'create' },
      { type: 'text', label: '上次核对的构建来源', bind: { submitted: 'create', name: 'body' } },
      ...readBack,
    ] },
  ] },
};
