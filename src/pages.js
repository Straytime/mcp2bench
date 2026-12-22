import { components, readPointer, webUrl } from './workbenches.js';
import { browserScript } from './browser.js';
import { css } from './design.js';
import { canAllowRead, canAllowWrite, canEditEndpoint, sourceConnectionPath } from './source-connections.js';

const escapedCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const brandMark = `<svg class="brand-mark" viewBox="0 0 44 44" fill="currentColor" aria-hidden="true">
  <path d="M3 22V9a6 6 0 0 1 6-6h13v5H10a2 2 0 0 0-2 2v12zM41 22v13a6 6 0 0 1-6 6H22v-5h12a2 2 0 0 0 2-2V22z"/>
  <circle cx="14" cy="30" r="6.2"/><circle cx="30" cy="14" r="6.2"/><path d="M12 28 28 12l4 4-16 16z"/>
</svg>`;

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => escapedCharacters[character]);
}

export function homePage(workbenches) {
  const byTitle = Map.groupBy(workbenches, workbench => workbench.title);
  const body = workbenches.length
    ? `<ul class="workbench-list">${workbenches.map(({ id, title }) => {
        const detail = byTitle.get(title).length > 1 ? ` <small class="muted">${escapeHtml(id)}</small>` : '';
        return `<li><a href="/workbenches/${escapeHtml(id)}"><span>${escapeHtml(title)}${detail}</span></a></li>`;
      }).join('')}</ul>`
    : '<p>还没有工作台。告诉宿主 Agent 你想查看哪些数据、执行哪些操作，让它帮你搭建第一张工作台。</p>';
  return page('我的工作台', body, 'home');
}

let standalone, componentScript;

export async function workbenchPage({ id, title, query, queries, rowKey, columns = [], rows, calls, actions: allActions = [], filters = [], custom, preset }, searchParams, codexTarget) {
  const interactive = custom || preset;
  const actions = allActions.filter(action => !action.inputArgs);
  const controls = filters.map(({ id, label, path }) => {
    const selected = searchParams.get(id) ?? '';
    const values = new Set([selected, ...rows.map(({ record }) => readPointer(record, path))]);
    const options = [...values].filter(value => typeof value === 'string' && value).sort();
    return { id, label, path, selected, options };
  });
  const visibleRows = interactive ? rows : rows.filter(({ record }) => controls.every(({ path, selected }) =>
    selected === '' || readPointer(record, path) === selected));
  const selectionHeading = custom ? '<th scope="col">选择</th>' : '';
  const headings = columns.map(({ label }) => `<th scope="col">${escapeHtml(label)}</th>`).join('');
  const actionHeading = actions.length ? '<th scope="col">操作</th>' : '';
  const columnCount = columns.length + (actions.length ? 1 : 0) + (custom ? 1 : 0);
  const body = visibleRows.length
    ? visibleRows.map(({ key, cells }) => {
        const data = cells.map((value, index) => `<td>${cell(value, columns[index])}</td>`).join('');
        const radio = custom ? `<td><input type="radio" name="record" value="${escapeHtml(key)}" aria-label="选择 ${escapeHtml(key)}"></td>` : '';
        return `<tr>${radio}${data}${actions.length ? actionCell(id, key, actions, custom) : ''}</tr>`;
      }).join('')
    : `<tr><td colspan="${columnCount}">暂无记录</td></tr>`;
  const form = controls.length || preset || (custom && (query || queries))
    ? filterForm(controls, { custom, preset }) : '';
  const table = columns.length ? `<div class="table-scroll"><table><thead><tr>${selectionHeading}${headings}${actionHeading}</tr></thead><tbody>${body}</tbody></table></div>` : '';
  const data = {
    id, columns, filters, custom, preset, calls: preset ? calls : undefined, actions: custom ? allActions : undefined,
    writes: calls?.filter(call => call.access === 'write'),
    rows: visibleRows.map(({ key, record, source }) => ({
      source, ...(rowKey === undefined ? { rowPosition: Number(key) + 1 } : { key }),
      ...(interactive && { record, filterValues: filters.map(({ path }) => readPointer(record, path)) }),
    })),
  };
  if (preset && [...components(preset)].some(part => part.type === 'custom')) {
    data.componentScript = await (componentScript ??= browserScript('./component-frame.js'));
  }
  const views = interactive ? `
    ${preset ? '<div id="preset"></div>' : `<div class="views">${table}<section id="custom"></section></div>`}
    <dialog aria-labelledby="review-title" aria-describedby="review-source">
      <h2 id="review-title"></h2>
      <p class="muted" id="review-source"></p><dl></dl>
      <form method="post">
        <input type="hidden" name="request">
        <button type="button" autofocus>取消</button>
        <button type="submit" class="primary">确认提交</button>
      </form>
    </dialog>` : table;
  const script = await (standalone ??= browserScript('./standalone.js'));
  return page(title, `
    <div class="workbench-bar">
      <header class="workbench-title">
        <a href="/" aria-label="返回工作台首页">${brandMark}<span>MCP2bench</span></a>
        <h1>${escapeHtml(title)}</h1>
        <button type="button" id="annotate" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3H3v4m8-4h2m4 0h4v4M3 11v2m0 4v4h4m5-9 9 3-4 2-2 4z"/></svg>标注</button>
        <button type="button" id="ask-agent" aria-expanded="false" aria-controls="ask"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-6 4V7a3 3 0 0 1 3-3ZM8 10h8m-8 4h5"/></svg>问 Agent</button>
      </header>
      <div id="annotation-controls">
        <span id="annotation-hint" hidden></span>
        <button type="button" id="cancel-annotation" hidden>退出标注</button>
      </div>
    </div>
    <p id="action-error" role="alert" hidden></p>
    <div id="workbench-content">${form}${views}</div>
    <div id="drag-outline" hidden></div>
    <form id="ask" hidden>
      <div class="ask-heading">
        <label for="question">向 Agent 提问</label>
        ${codexTarget ? `<span id="ask-target">Codex 对话 · …${codexTarget}</span>` : ''}
        <span id="ask-status" role="status">${codexTarget ? '' : '未关联对话，复制后请粘贴。'}</span>
      </div>
      <div id="selection-preview">
        <img id="crop-preview" alt="裁剪预览" hidden>
        <output id="selection"></output>
        <button type="button" id="clear-selection" hidden>清除选区</button>
      </div>
      <div class="ask-input">
        <textarea id="question" rows="1" placeholder="写下关于这张工作台的问题…"></textarea>
        <div class="ask-actions">
          ${codexTarget ? '<button type="button" id="copy-question" disabled>复制问题</button>' : ''}
          <button type="submit" class="primary" disabled>${codexTarget ? '发送给 Codex' : '复制问题'}</button>
        </div>
      </div>
      <textarea id="manual-copy" aria-label="手动复制的完整问题" rows="3" readonly hidden></textarea>
    </form>
    <script type="application/json" id="view-data">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>
    ${script}`, 'workbench');
}

function filterForm(controls, { custom, preset }) {
  const fields = controls.map(({ id, label, selected, options }) => {
    const values = options.map(value => {
      const escaped = escapeHtml(value);
      return `<option value="${escaped}"${value === selected ? ' selected' : ''}>${escaped}</option>`;
    }).join('');
    return `<label>${escapeHtml(label)} <select name="${escapeHtml(id)}"><option value="">全部</option>${values}</select></label>`;
  }).join('');
  if (custom || preset) return `<div class="filters">
    ${fields}<output class="muted" id="count"></output><button id="clear" hidden>取消选择</button>
    ${preset ? '<button type="button" id="annotate-quote">摘录选中文字</button>' : ''}
  </div>`;
  return `<form method="get" class="filters">${fields}<button type="submit">筛选</button></form>`;
}

function actionCell(workbenchId, key, actions, custom) {
  const query = new URLSearchParams({ row: key });
  const controls = actions.map(({ id, label }) => custom
    ? `<button type="button" value="${id}">${escapeHtml(label)}</button>`
    : `<form method="post" action="/workbenches/${workbenchId}/actions/${id}?${query}"><button type="submit">${escapeHtml(label)}</button></form>`);
  return `<td><div class="row-actions">${controls.join('')}</div></td>`;
}

export function actionPage(workbench, action, result) {
  let content;
  switch (result.status) {
    case 'success':
    case 'feedback': {
      const message = result.status === 'success' ? '操作成功。' : result.message;
      const link = result.url ? `<a href="${escapeHtml(result.url)}" target="_blank" rel="noreferrer">查看结果</a>` : '';
      content = `<p>${escapeHtml(message)}${link}</p>`;
      break;
    }
    case 'unconfirmed':
      content = '<p>已收到工具返回，尚未确认业务结果。请到源系统核对。</p>';
      break;
    case 'no-reply':
    case 'unknown': {
      const reason = result.status === 'no-reply' ? '未收到工具回执。' : '';
      content = `<p>${reason}操作结果不确定。请先到源系统核对，再决定是否重试。</p>`;
      break;
    }
    case 'missing-row':
      content = '<p>这条记录已经不在当前工作台中。请返回工作台查看最新记录。</p>';
      break;
    case 'changed':
      content = '<p>操作或目标记录已更改。请返回工作台重新核对。</p>';
      break;
    case 'failed':
      content = `<p>操作失败。请到源系统核对后再试。</p><p>${escapeHtml(result.message)}</p>`;
      break;
  }
  const role = ['success', 'feedback'].includes(result.status) ? 'status' : 'alert';
  return page(action.label, `
    <div class="result" role="${role}">${content}</div>
    ${reconnectLink(result.reconnectUrl)}
    <p class="back"><a href="/workbenches/${workbench.id}">返回${escapeHtml(workbench.title)}</a></p>`);
}

function reconnectLink(url) {
  return url ? `<p><a href="${escapeHtml(url)}">重新连接来源</a></p>` : '';
}

export function messagePage(title, message, reconnectUrl) {
  return page(title, `<p role="alert">${escapeHtml(message)}</p>${reconnectLink(reconnectUrl)}`);
}

const connectionMethods = { cursor: 'Cursor 账号', oauth: 'OAuth', bearer: 'Bearer 令牌', 'api-key': 'API Key' };
const oauthNotices = new Map([
  ['cancelled', 'OAuth 授权已取消。可以重新授权，或返回原来的搭台对话。'],
  ['failed', 'OAuth 授权失败。请检查服务方的账号和授权范围，再试一次。'],
  ['invalid', '这次 OAuth 授权已失效。请使用当前授权链接，或重新授权。'],
]);

export function sourceConnectionPage(source, { tools, error, permissionsSaved, authorizationUrl, oauthOutcome, cursorLoginUrl, cursorLoginError } = {}) {
  const oauthNotice = oauthNotices.get(oauthOutcome);
  const status = tools && !oauthNotice ? `<p role="status"><strong>已连接。${permissionsSaved ? '已保存工具权限。' : ''}</strong>返回原来的搭台对话，告诉 Agent 已完成连接。</p>` : '';
  const feedback = error || cursorLoginError ? `<p role="alert">${escapeHtml(cursorLoginError ?? error)}</p>` : '';
  const action = escapeHtml(sourceConnectionPath(source.source));
  const connector = source.cursorConnector ? `<dt>Cursor 连接器</dt><dd>${escapeHtml(source.cursorConnector)}</dd>` : '';
  const { credential } = source;
  const account = credential?.type === 'cursor' ? credential.account : null;
  const method = credential ? `<dt>当前连接方式</dt><dd>${connectionMethods[credential.type]}</dd>` : '';
  const identity = account ? `<dt>Cursor 账号</dt><dd>${escapeHtml(account.email ?? account.id)}</dd>` : '';
  const address = source.url && !canEditEndpoint(source) ? `<dt>MCP 地址</dt><dd>${escapeHtml(source.url)}</dd>` : '';
  const endpoint = canEditEndpoint(source) ? `<form method="post" action="${action}">
    <label>直连 MCP 地址 <input name="url" type="url" value="${escapeHtml(source.url ?? '')}" required></label>
    <button name="operation" value="endpoint">确认直连地址</button>
  </form>` : '';
  const pending = cursorLoginUrl ? `
    <p class="pending" role="status">等待 Cursor 账号确认。</p>
    <p><a href="${escapeHtml(cursorLoginUrl)}" target="_blank" rel="noreferrer">打开 Cursor 官方页面确认账号</a></p>
    <p>完成账号确认后，<a href="${action}">回到这里检查连接</a>。</p>
    <form method="post" action="${action}">
      <button name="operation" value="cursor-cancel">取消账号确认</button>
    </form>` : authorizationUrl ? `
    <p class="pending" role="status">等待服务方授权。请在服务方页面选择要连接的账号和工作区。</p>
    <p><a rel="noreferrer" href="${escapeHtml(authorizationUrl)}">打开服务方授权页</a></p>
    <form method="post" action="${action}">
      <input type="hidden" name="operation" value="cancel-oauth">
      <button type="submit">取消授权</button>
    </form>` : '';
  const signIn = source.cursorConnector && !cursorLoginUrl ? `
    <form method="post" action="${action}">
      <button name="operation" value="cursor">${account ? '重新连接 Cursor 账号' : '连接 Cursor 账号'}</button>
    </form>` : '';
  const oauth = source.url && !authorizationUrl ? `
    <form method="post" action="${action}">
      <input type="hidden" name="operation" value="oauth">
      ${credential ? '<p class="muted">可以在服务方页面选择账号和工作区。授权成功后，请重新确认工具权限。</p>' : ''}
      <button type="submit">${credential?.type === 'oauth' ? '重新进行 OAuth 授权' : '使用服务方 OAuth 授权'}</button>
    </form>` : '';
  const readOnly = tools?.filter(tool => tool.annotations?.readOnlyHint === true);
  const readTools = permissionChoices(tools, canAllowRead, 'read', 'readable');
  const writeTools = permissionChoices(tools, canAllowWrite, 'write', 'writable');
  const permissions = readTools || writeTools ? `
    <form class="permissions" method="post" action="${action}">
      <input type="hidden" name="operation" value="permissions">
      ${readTools ? `<fieldset><legend>允许查询</legend>
        <p class="muted">以下工具未标明读写类型。请只勾选已确认不会修改数据的工具。</p>${readTools}</fieldset>` : ''}
      ${writeTools ? `<fieldset><legend>允许写入</legend>
        <p class="muted">只勾选工作台动作需要的工具。${readTools ? '同一工具只能选择一种权限。' : ''}</p>${writeTools}</fieldset>` : ''}
      <button class="primary" type="submit">保存权限</button>
    </form>` : '';
  const connections = `<div class="connection-options">
    ${signIn}${endpoint}
    ${source.url ? `<form method="post" action="${action}">
      <label>凭据类型 <select name="type"><option value="bearer">Bearer 令牌</option><option value="api-key">API Key</option></select></label>
      <label>API Key 请求头 <input name="header" value="X-API-Key"></label>
      <label>凭据 <input name="credential" type="password" autocomplete="off" required></label>
      ${credential ? '<p class="muted">更换凭据后，请重新确认工具权限。</p>' : ''}
      <button class="primary" type="submit">${credential ? '验证并替换凭据' : '连接并获取工具列表'}</button>
    </form>` : ''}
    ${oauth}</div>`;
  return page(`连接 ${source.label}`, `
    <dl class="source-info">${method}${identity}${connector}${address}</dl>
    ${status}${feedback}
    ${feedback && credential ? `<p><a href="${action}">重新检查连接和权限</a></p>` : ''}
    ${oauthNotice ? `<p role="${oauthOutcome === 'cancelled' ? 'status' : 'alert'}">${oauthNotice}${tools ? '原连接仍可用。' : ''}</p>` : ''}
    ${pending}
    ${readOnly?.length ? `<details><summary>已允许的只读工具（${readOnly.length}）</summary>
      <ul>${readOnly.map(tool => `<li>${escapeHtml(tool.name)}</li>`).join('')}</ul></details>` : ''}
    ${permissions}
    ${pending || (tools && !feedback && !oauthNotice)
      ? `<details><summary>${pending ? '其他连接方式' : '更换连接方式或重新授权'}</summary>${connections}</details>`
      : connections}`);
}

function permissionChoices(tools, canAllow, field, permission) {
  return tools?.filter(canAllow).map(tool => {
    const name = escapeHtml(tool.name);
    const title = tool.title ?? tool.annotations?.title;
    const label = title && title !== tool.name ? `${escapeHtml(title)} <span class="muted">${name}</span>` : name;
    return `<label><input type="checkbox" name="${field}" value="${name}"${tool[permission] ? ' checked' : ''}> ${label}</label>`;
  }).join('');
}

function cell(value, column) {
  if (value === null) return '';
  const text = escapeHtml(typeof value === 'object' ? JSON.stringify(value) : value);
  const url = column.type === 'link' ? webUrl(value) : null;
  return url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${text}</a>` : text;
}

function page(title, body, kind = 'public') {
  const workbench = kind === 'workbench';
  const brand = `${brandMark}MCP2bench`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}${workbench ? '' : ' · MCP2bench'}</title>
<style id="bench-style">${css}</style>
<style>
  main { width: min(76rem, calc(100% - 2rem)); margin: clamp(1rem, 4vw, 3rem) auto; }
  .brand-mark { width: 1em; height: 1em; color: var(--accent); flex: none; }
  .brand-bar { padding: 1rem clamp(1rem, 3vw, 2.5rem); border-bottom: 1px solid var(--line); }
  .brand-bar > * { display: flex; width: fit-content; align-items: center; gap: .3em; font: 600 1.375rem/1.15 var(--font-title); letter-spacing: -.05em; color: inherit; text-decoration: none; }
  .brand-bar a:hover { color: var(--accent); }
  .public-page { width: min(42rem, calc(100% - 2.5rem)); margin-block: clamp(2rem, 7vh, 5rem); overflow-wrap: anywhere; }
  .public-page h1 { font: 600 1.75rem/1.35 var(--font-title); letter-spacing: -.025em; margin: 0 0 1.5rem; }
  .workbench-list { padding: 0; list-style: none; border-top: 1px solid var(--line); }
  .workbench-list a {
    display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 1rem .125rem;
    border-bottom: 1px solid var(--line); color: inherit; font-weight: 500; text-decoration: none;
  }
  .workbench-list a::after {
    content: ""; flex: none; width: .45rem; height: .45rem; margin-right: .375rem;
    border: solid var(--muted); border-width: 1.5px 1.5px 0 0; transform: rotate(45deg);
  }
  .workbench-list a:hover { background: var(--subtle); color: var(--accent); }
  .result[role=status] { font-size: inherit; color: var(--ink); }
  .result p:first-child { font-weight: 600; }
  .result a { display: block; width: fit-content; margin-top: 1rem; font-weight: 500; }
  .result p + p { color: var(--muted); }
  .back { border-top: 1px solid var(--line); margin-top: 1.5rem; padding-top: 1.5rem; }
  .source-info { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--space) 1rem; }
  .source-info dt { color: var(--muted); }
  .source-info dd { margin: 0; font-weight: 500; }
  .public-page [role=status] strong { color: var(--success); }
  .public-page .pending { color: var(--warning); }
  .public-page details { margin-top: 1.5rem; padding-top: 1rem; border-top: 1px solid var(--line); }
  .public-page summary { color: var(--accent); font-weight: 500; cursor: pointer; }
  .permissions { margin-top: 1.5rem; border-top: 1px solid var(--line); }
  .permissions fieldset { margin: 1.5rem 0 1rem; padding: 0; min-width: 0; border: 0; }
  .permissions legend { padding: 0; font-weight: 600; font-size: 1rem; }
  .permissions p { margin: .25rem 0 var(--space); }
  .permissions label {
    display: flex; align-items: center; gap: .75rem; padding: .625rem .75rem; margin-inline: -.75rem;
    font-weight: 500; border-radius: var(--radius); cursor: pointer;
  }
  .permissions label:hover, .permissions label:focus-within { background: var(--subtle); }
  .permissions label .muted { margin-left: auto; font-weight: 400; }
  .permissions input { flex: none; width: 1rem; height: 1rem; margin: 0; cursor: pointer; }
  .permissions button { display: block; margin-left: auto; }
  .connection-options form {
    display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; margin-top: 1.5rem;
    padding-top: 1.5rem; border-top: 1px solid var(--line);
  }
  details .connection-options form:first-child { border-top: 0; padding-top: 0; }
  .connection-options label { display: grid; gap: var(--space); font-size: .875rem; font-weight: 500; }
  .connection-options :is(input, select) { width: 100%; font-size: 1rem; font-weight: 400; }
  .connection-options form:has(option[value=bearer]:checked) label:has([name=header]) { display: none; }
  .connection-options p { margin: 0; }
  .connection-options button { justify-self: start; }
  .filters { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; margin-bottom: 1rem; }
  .filters label {
    display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: var(--space);
    min-width: 0; max-width: 100%; overflow-wrap: anywhere; font-size: .875rem; font-weight: 500;
  }
  .filters select { min-width: 0; font-weight: 400; text-overflow: ellipsis; }
  .filters:not(:has(label, #annotate-quote)):has(#count:empty) { display: none; }
  #annotate-quote { border-color: transparent; text-decoration: underline; text-underline-offset: .22em; padding-inline: .25rem; }
  #count { margin-left: auto; }
  .views { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(3 * var(--space)); align-items: start; }
  @media (min-width: 54rem) {
    .views:has(.table-scroll) { grid-template-columns: minmax(0, 3fr) minmax(20rem, 2fr); }
  }
  #custom { overflow: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
  .views .table-scroll { max-height: 65vh; }
  #custom iframe { display: block; width: 100%; height: 65vh; border: 0; }
  #custom [role=alert] { margin: 1rem; }
  #preset :is(.table-scroll, .bench-list) { max-height: 52vh; }
  #preset .table-scroll { overflow-wrap: normal; }
  #preset tbody tr[data-key] { cursor: pointer; }
  @media (width < 48rem) {
    #preset .bench-split > :first-child :is(.bench-list, .table-scroll):has([aria-pressed=true], :checked) {
      max-height: clamp(8rem, 18vh, 12rem);
    }
    .filters label { flex: 1 1 9rem; }
  }
  .row-actions { display: flex; flex-wrap: wrap; gap: var(--space); white-space: nowrap; }
  .workbench { margin-top: 0; }
  .workbench-bar {
    position: sticky; top: 0; z-index: 2;
    margin-bottom: 1.25rem; border-bottom: 1px solid var(--line); background: var(--surface);
  }
  .workbench-title { display: flex; gap: var(--space); align-items: center; padding-block: 1rem; }
  .workbench-title a, .workbench-title button { display: inline-flex; align-items: center; gap: .4rem; flex: none; }
  .workbench-title a { text-decoration: none; font: 600 1.125rem var(--font-title); letter-spacing: -.05em; color: inherit; }
  .workbench-title a:hover { text-decoration: underline; }
  .workbench-title h1 {
    margin: 0 auto 0 .5rem; padding-left: 1rem; border-left: 1px solid var(--line);
    font: 600 clamp(1.2rem, 2.5vw, 1.65rem)/1.3 var(--font-title);
    overflow-wrap: anywhere; text-wrap: balance; max-height: 3lh; overflow: auto;
  }
  .workbench-title button svg { width: 1.125rem; height: 1.125rem; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linejoin: round; stroke-linecap: round; }
  #ask-agent[aria-expanded=true] { background: var(--selected); border-color: var(--accent); }
  #ask:not([hidden]) {
    position: sticky; bottom: var(--space); z-index: 1;
    display: grid; gap: var(--space); margin-top: 1rem; padding: .875rem 1rem;
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    box-shadow: 0 .25rem 1rem #1a2d2910;
  }
  #annotation-controls { display: flex; gap: var(--space); align-items: center; justify-content: end; }
  #annotation-controls:has(button:not([hidden])) { padding-bottom: .75rem; }
  #annotation-controls button { flex: none; }
  #selection-preview { display: flex; gap: var(--space); align-items: center; flex-wrap: wrap; }
  #selection-preview:has(#clear-selection[hidden]) { display: none; }
  #selection { color: var(--accent); font-size: .9rem; overflow-wrap: anywhere; white-space: pre-wrap; max-height: min(8rem, 20vh); overflow: auto; }
  #annotation-controls button, #clear-selection { font-size: .875rem; padding: .25rem .6rem; }
  .row-picker { display: none; position: sticky; right: 0; background: var(--surface); white-space: nowrap; }
  #drag-outline { position: fixed; z-index: 2; pointer-events: none; box-sizing: border-box; border: 2px solid var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
  #crop-preview { max-width: 100%; max-height: min(8rem, 20vh); border: 1px solid var(--line); border-radius: 4px; }
  [data-annotation-mode] { touch-action: none; user-select: none; cursor: crosshair; }
  [data-annotation-mode] :is(a, input, select, button, textarea) { cursor: inherit; }
  [data-annotation-mode] :is(.table-scroll, .bench-list, #custom) { touch-action: none; }
  [data-annotation-mode] iframe { pointer-events: none; }
  [data-annotation-mode] #annotate-quote { visibility: hidden; }
  [data-annotation-mode] .row-picker { display: table-cell; }
  [data-cropping] { cursor: progress; }
  [data-annotation-mode]:not([data-cropping]) [data-annotation-hover] { outline: 2px dashed var(--accent); outline-offset: -2px; }
  [data-annotation-mode]:not([data-cropping]) [data-annotation-selected] { outline: 2px solid var(--accent); outline-offset: -2px; background-color: var(--selected); }
  [data-annotation-mode]:not([data-cropping]) a:is([data-annotation-hover], [data-annotation-selected]) { outline-offset: 2px; }
  .ask-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: .25rem .75rem; }
  .ask-heading label { font-weight: 600; }
  .ask-input { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: var(--space); }
  .ask-actions { display: flex; justify-content: end; gap: var(--space); }
  @media (max-width: 42rem) {
    .workbench-title a span { display: none; }
    .workbench-title a { font-size: 1.4rem; padding-block: .4rem; }
    .workbench-title h1 { border: 0; padding: 0; margin-left: 0; }
  }
  @media (max-width: 32rem) {
    .workbench-title { padding-block: .75rem; }
    .workbench-title button { padding-inline: .5rem; }
    .workbench-title button svg { display: none; }
    #ask:not([hidden]) { padding: .75rem; }
    .ask-input { grid-template-columns: minmax(0, 1fr); }
  }
  #ask textarea { width: 100%; resize: vertical; field-sizing: content; max-height: 8rem; }
  dialog {
    box-sizing: border-box; width: min(32rem, calc(100% - 2rem)); padding: clamp(1rem, 4vw, 1.5rem);
    border: 1px solid var(--line); border-radius: calc(var(--radius) + 6px); background: var(--surface);
    color: inherit; overflow-wrap: anywhere; box-shadow: 0 10px 32px -6px #182d2924;
  }
  dialog::backdrop { background: #19302b59; }
  dialog h2 { font: 600 1.375rem/1.35 var(--font-title); margin: 0; }
  #review-source { margin: .375rem 0 1.25rem; }
  dialog dt { color: var(--muted); font-size: .8125rem; }
  dialog dd { margin: 0 0 .75rem; white-space: pre-wrap; }
  dialog form { display: flex; flex-wrap: wrap; justify-content: end; gap: var(--space); border-top: 1px solid var(--line); padding-top: 1rem; }
</style>
</head>
<body>
${workbench ? '' : `<header class="brand-bar">${kind === 'home' ? `<span>${brand}</span>` : `<a href="/" aria-label="返回工作台首页">${brand}</a>`}</header>`}
<main class="${workbench ? 'workbench' : 'public-page'}">
${workbench ? '' : `<h1>${escapeHtml(title)}</h1>`}
${body}
</main>
</body>
</html>`;
}
