export const searchPreset = {
  id: 'openai-docs', title: 'OpenAI 文档查阅',
  calls: [
    {
      id: 'search', source: 'openai-docs', tool: 'search_openai_docs', access: 'read',
      args: { limit: 5 }, inputArgs: { query: { input: 'query' } },
    },
    {
      id: 'detail', source: 'openai-docs', tool: 'fetch_openai_doc', access: 'read',
      inputArgs: { url: { selected: '/url' }, anchor: { selected: '/anchor', fallback: '' } },
    },
  ],
  preset: { type: 'stack', children: [
    { type: 'search', id: 'query', label: '搜索', placeholder: '输入关键词，例如 MCP Streamable HTTP', call: 'search' },
    { type: 'split', children: [
      { type: 'list', label: '搜索结果', from: 'search', path: '/hits', onSelect: 'detail', fields: [
        { label: '标题', path: '/hierarchy/lvl1' },
        { label: '章节', path: '/hierarchy/lvl2' },
        { label: '地址', path: '/url' },
      ] },
      { type: 'stack', children: [
        { type: 'detail', label: '文档来源', fields: [
          { label: '标题', path: '/hierarchy/lvl1' },
          { label: '章节', path: '/hierarchy/lvl2' },
          { label: '地址', path: '/url', type: 'link' },
        ] },
        { type: 'text', label: '原文', from: 'detail', path: '', quote: {
          title: { selected: '/hierarchy/lvl1' }, url: { selected: '/url' }, query: { submitted: 'search', name: 'query' },
        } },
      ] },
    ] },
  ] },
};
