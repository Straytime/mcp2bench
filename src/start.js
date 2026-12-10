import { createRunner } from './server.js';

const port = Number(process.env.WORKBENCH_PORT ?? 4321);
const runner = await createRunner({
  dataDir: process.env.WORKBENCH_DATA_DIR,
  sourcesFile: process.env.WORKBENCH_SOURCES,
});

runner.listen(port, '127.0.0.1', () => {
  const url = 'http://127.0.0.1:' + runner.address().port;
  console.log(`MCP2bench: ${url} (MCP: ${url}/mcp)`);
});

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => runner.close());
