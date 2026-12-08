const escapedCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => escapedCharacters[character]);
}

export function homePage(workbenches) {
  const body = workbenches.length
    ? `<ul>${workbenches.map(({ id, title }) => `<li><a href="/workbenches/${escapeHtml(id)}">${escapeHtml(title)}</a></li>`).join('')}</ul>`
    : '<p>还没有工作台。可以在 Codex 中提出需求来创建一张。</p>';
  return page('MCP2bench', body);
}

export function tablePage({ title, columns, rows }) {
  const headings = columns.map(({ label }) => `<th scope="col">${escapeHtml(label)}</th>`).join('');
  const body = rows.length
    ? rows.map(({ cells }) => `<tr>${cells.map((value, index) => `<td>${cell(value, columns[index])}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${columns.length}">暂无记录</td></tr>`;
  return page(title, `<div class="table-scroll"><table><thead><tr>${headings}</tr></thead><tbody>${body}</tbody></table></div>`, true);
}

export function messagePage(title, message) {
  return page(title, `<p>${escapeHtml(message)}</p>`, true);
}

function cell(value, column) {
  if (value === null) return '';
  const text = escapeHtml(typeof value === 'object' ? JSON.stringify(value) : value);
  if (column.type === 'link' && typeof value === 'string') {
    const url = URL.parse(value);
    if (url && ['http:', 'https:'].includes(url.protocol)) {
      return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noreferrer">${text}</a>`;
    }
  }
  return text;
}

function page(title, body, showHome = false) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { font-family: system-ui, sans-serif; color: #202721; background: #f7f8f5; }
  main { width: min(72rem, calc(100% - 3rem)); margin: 3rem auto; }
  h1 { font-size: clamp(1.7rem, 4vw, 2.35rem); }
  a { color: #176041; text-underline-offset: 0.2em; }
  li { margin-block: 0.6rem; }
  .table-scroll { overflow-x: auto; border: 1px solid #dce2da; border-radius: 0.65rem; background: #fff; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 0.8rem 1rem; border-bottom: 1px solid #e5e9e3; text-align: left; vertical-align: top; }
  th { background: #eef2ed; }
  tr:last-child td { border-bottom: 0; }
  tbody a { overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
${showHome ? '<nav><a href="/">MCP2bench</a></nav>' : ''}
<h1>${escapeHtml(title)}</h1>
${body}
</main>
</body>
</html>`;
}
