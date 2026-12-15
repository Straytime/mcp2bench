import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';

const run = promisify(execFile);

export function createCodex(env) {
  const handoffs = new Map();

  function connect(workbench, extra) {
    const agent = extra.requestInfo?.headers['user-agent'];
    const threadId = extra._meta?.threadId;
    if (!agent?.startsWith('codex-mcp-client/') || !z.uuid().safeParse(threadId).success) return workbench;

    const now = Date.now();
    for (const [key, target] of handoffs) {
      if (target.expires <= now) handoffs.delete(key);
    }
    const token = randomUUID();
    handoffs.set(token, { id: workbench.id, threadId, expires: now + 8 * 60 * 60_000 });
    return { ...workbench, collaborationUrl: workbench.url + '?_codex=' + token };
  }

  function lookup(id, token) {
    const target = handoffs.get(token);
    if (target?.id === id && target.expires > Date.now()) return target.threadId;
  }

  async function send(id, { handoff, message }) {
    const threadId = lookup(id, handoff);
    if (!threadId) return 410;
    if (typeof message !== 'string' || !message.trim()) return 400;
    await run('codex', ['queue', '--thread', threadId, '--message', message], { env, timeout: 15_000 });
    return 204;
  }

  return { connect, lookup, send };
}
