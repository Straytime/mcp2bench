export const searchExample = {
  id: 'openai-docs-search', title: 'OpenAI 文档查阅',
  reads: [
    { id: 'search', source: 'openai-docs', tool: 'search_openai_docs', args: { limit: 5 }, inputArgs: ['query'] },
    { id: 'detail', source: 'openai-docs', tool: 'fetch_openai_doc', inputArgs: ['url', 'anchor'] },
  ],
  custom: {
    html: `<h2 id="heading">搜索文档</h2>
<div class="bar">
  <input id="query" type="search" aria-label="搜索 OpenAI 文档" placeholder="输入关键词，例如 MCP Streamable HTTP">
  <button class="primary" id="search">搜索</button>
</div>
<p id="status" role="status">搜索后点选一条结果，在这里阅读原文。</p>
<div id="error" role="alert"></div>
<main>
  <div id="results"></div>
  <article hidden>
    <header class="bar">
      <h2 id="title"></h2>
      <button id="quote">引用选中段落</button>
    </header>
    <div id="url" class="muted"></div>
    <div id="detail"></div>
  </article>
</main>`,
    css: `.bar { display: flex; gap: var(--space); }
input { flex: 1; min-width: 0; }
main { display: grid; grid-template-columns: 1fr 2fr; gap: calc(2 * var(--space)); }
#results, article { min-width: 0; max-height: calc(100vh - 10rem); overflow: auto; }
#results button { width: 100%; text-align: left; margin-bottom: var(--space); }
small { display: block; font-weight: 400; }
header { position: sticky; top: 0; background: var(--surface); padding-bottom: var(--space); align-items: start; }
#title { flex: 1; margin: 0; }
#detail { margin-top: 1rem; white-space: pre-wrap; line-height: 1.7; }
@media (max-width: 42rem) {
  main { grid-template-columns: 1fr; }
  #results:has([aria-pressed=true]) { max-height: 30vh; }
}`,
    js: `const find = selector => document.querySelector(selector);
const input = find('#query');
const results = find('#results');
const statusLine = find('#status');
const article = find('article');
const detail = find('#detail');
const quote = find('#quote');
const error = find('#error');

let latest = 0;
async function read(id, inputs) {
  const request = ++latest;
  detail.textContent = error.textContent = '';
  quote.disabled = true;
  try {
    const value = await bench.read(id, inputs);
    if (request === latest) return value;
  } catch (e) {
    if (request !== latest) return;
    statusLine.textContent = '';
    const retry = id === 'search' ? '搜索失败，点击搜索重试。' : '读取失败，点击该结果重试。';
    error.textContent = retry + e.message;
  }
}

quote.onmousedown = event => event.preventDefault();
input.onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing) find('#search').click();
};
find('#search').onclick = async () => {
  const query = input.value.trim();
  if (!query) return;
  results.replaceChildren();
  article.hidden = true;
  find('#heading').textContent = '「' + query + '」的搜索结果';
  statusLine.textContent = '正在搜索…';
  const data = await read('search', { query });
  if (!data) return;
  statusLine.textContent = data.hits.length ? '点选结果阅读原文。' : '无结果，请换个关键词。';
  for (const { hierarchy, url, anchor } of data.hits) {
    const title = [hierarchy.lvl1, hierarchy.lvl2].filter(Boolean).join(' · ') || url;
    const button = document.createElement('button');
    const heading = document.createElement('strong');
    const source = document.createElement('small');
    heading.textContent = title;
    source.textContent = url;
    source.className = 'muted';
    button.append(heading, source);
    button.setAttribute('aria-pressed', false);
    button.onclick = () => openResult(button, { title, url, query }, anchor);
    results.append(button);
  }
};

async function openResult(button, context, anchor) {
  results.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', false);
  button.setAttribute('aria-pressed', true);
  article.hidden = false;
  button.scrollIntoView?.({ block: 'nearest' });
  find('#title').textContent = context.title;
  find('#url').textContent = context.url;
  statusLine.textContent = '正在读取原文…';
  const body = await read('detail', { url: context.url, anchor: anchor || '' });
  if (body === undefined) return;
  detail.textContent = body;
  article.scrollTop = 0;
  statusLine.textContent = '选中正文后，可引用到下方提问区。';
  quote.disabled = false;
  quote.onclick = () => {
    const selection = getSelection();
    const text = detail.contains(selection.anchorNode) && detail.contains(selection.focusNode)
      ? selection.toString() : '';
    bench.quote(text, context);
  };
}`,
  },
};
