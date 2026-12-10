import { joinSession } from '@microsoft/copilot-sdk/extension';
import { githubMcpServer as serverName, startCopilotBridge } from '../../../src/copilot.js';

const session = await joinSession();
const mcp = session.rpc.mcp;
const { servers } = await mcp.listConfigured();
const github = servers.find(server => server.name === serverName);
// The builtin can be absent from configuration inventory until the host starts it by name.
if (!github || (github.source === 'builtin' && github.enabled && github.live?.status !== 'connected')) {
  try {
    await mcp.startServer({ serverName });
  } catch (error) {
    console.error(error.message);
  }
}
const bridge = await startCopilotBridge({ session, dataDir: process.env.WORKBENCH_DATA_DIR });
process.once('SIGTERM', () => void bridge.close().finally(() => process.exit()));
