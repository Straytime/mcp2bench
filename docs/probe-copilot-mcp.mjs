import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [repository, issue, expectedCreatedAt] = process.argv.slice(2);
assert.match(repository ?? '', /^[^/ ]+\/[^/ ]+$/);
assert.match(issue ?? '', /^[1-9]\d*$/);
assert.ok(expectedCreatedAt, 'Pass the issue creation time verified in GitHub');
const issueNumber = Number(issue);
const [owner, repo] = repository.split('/');
const serverName = 'github-mcp-server';
const toolName = 'issue_read';

const scratch = await mkdtemp(join(tmpdir(), 'mcp2bench-copilot-github-'));
process.env.COPILOT_HOME = scratch;
for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_COPILOT_API_TOKEN']) {
  delete process.env[key];
}

const { CopilotClient, RuntimeConnection } = await import('@microsoft/copilot-sdk');
const client = new CopilotClient({
  mode: 'coding-agent',
  runtime: RuntimeConnection.forInProcess({ baseDirectory: scratch }),
});
let phase = 'host authentication';

try {
  await client.start();
  const { isAuthenticated, authType } = await client.getAuthStatus();
  assert.ok(isAuthenticated && authType === 'gh-cli');
  const { version, protocolVersion } = await client.getStatus();
  console.log(JSON.stringify({ version, protocolVersion, authType }));

  phase = 'built-in server discovery';
  const session = await client.createSession({
    workingDirectory: scratch,
    enableConfigDiscovery: true,
    github: { mcp: { additionalTools: [toolName] } },
    onPermissionRequest: () => ({ kind: 'reject' }),
  });
  const { servers } = await session.rpc.mcp.listConfigured();
  assert.ok(servers.some(server => server.name === serverName && server.source === 'builtin' && server.enabled));
  await session.rpc.mcp.startServer({ serverName });

  phase = 'read-only tool discovery';
  const { tools } = await session.rpc.mcp.listTools({ serverName });
  const tool = tools.find(candidate => candidate.name === toolName);
  assert.equal(tool?.annotations?.readOnlyHint, true);
  const input = { method: 'get', owner, repo, issue_number: issueNumber };
  for (const key of Object.keys(input)) assert.ok(tool.inputSchema.properties[key]);
  console.log(JSON.stringify({ serverName, toolName, required: tool.inputSchema.required, readOnly: true }));

  phase = 'private issue read';
  const receipt = await session.rpc.mcp.callTool({ serverName, toolName, arguments: input });
  assert.notEqual(receipt.isError, true);
  const data = receipt.structuredContent ?? JSON.parse(receipt.content.find(part => part.type === 'text').text);
  const record = data.issue ?? data;
  assert.equal(record.number, issueNumber);
  assert.equal(record.html_url, `https://github.com/${repository}/issues/${issue}`);
  assert.equal(record.created_at, expectedCreatedAt);
  console.log(JSON.stringify({ issueNumber, matchedPrivateIssue: true, structured: Boolean(receipt.structuredContent) }));
  await session.disconnect();
} catch {
  console.error(`Copilot MCP probe stopped at ${phase}.`);
  process.exitCode = 1;
} finally {
  await client.stop();
  await rm(scratch, { recursive: true, force: true });
}
