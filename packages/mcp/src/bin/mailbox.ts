import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadOptionalPeer } from '@jini-ai/core/optional-peer';
import { planAgentInstall } from '../agent-install/install.js';
import { mailboxTools } from '../server/mailbox.js';
import { createMcpToolServer, type McpToolServerOptions } from '../server/tool-server.js';

/** The daemon owns the mailbox store and is an optional peer, so it loads only when a mailbox command runs. */
function loadMailboxStore({ importStore = () => import('@jini-ai/daemon/live-chat/node') } = {}) {
  return loadOptionalPeer({ feature: 'Local peer mailbox', dependency: '@jini-ai/daemon', load: importStore }, {
    createError: ({ message, cause }) => Object.assign(new Error(message, { cause }), { code: 'MCP_MAILBOX_DAEMON_UNAVAILABLE' }),
  });
}

export function mailboxInstallPlans({ entry }: { entry: string }) {
  return (['claude', 'codex'] as const).map(slug => {
    const plan = planAgentInstall({ slug, ctx: { home: homedir(), platform: process.platform, serverName: 'jini-mailbox' },
      spec: { command: process.execPath, args: [entry, 'mailbox', slug], env: {} } });
    if (plan.kind !== 'cli') throw new Error('Mailbox installation needs the Claude and Codex CLI installers. Update Jini and retry.');
    return plan;
  });
}

function install() {
  const failed: string[] = [];
  for (const plan of mailboxInstallPlans({ entry: fileURLToPath(new URL('./serve.js', import.meta.url)) })) {
    const run = ({ argv }: { argv: string[] }) => spawnSync(plan.bin, argv, { stdio: 'ignore', timeout: 15_000 }).status === 0;
    if (!run({ argv: plan.getArgv }) && !run({ argv: plan.addArgv })) failed.push(plan.bin);
  }
  if (failed.length) throw new Error(`Mailbox registration failed for ${failed.join(', ')}. Check that each CLI is on PATH and rerun jini-mcp mailbox install.`);
  process.stderr.write('Mailbox registered. Restart Claude Code and Codex, then call list_peers.\n');
}

export async function serveMailbox({ name, directory, streams, unique = false }: {
  name: string; unique?: boolean; directory?: string; streams?: Pick<McpToolServerOptions, 'stdin' | 'stdout'>;
}) {
  const { openMailbox } = await loadMailboxStore();
  const box = openMailbox({ name, unique, ...(directory ? { directory } : {}) });
  try {
    await createMcpToolServer({
      name: 'jini-mailbox', version: '1', resolveBaseUrl: () => '',
      tools: mailboxTools.map(tool => ({ ...tool, handler: ({ args }) => box.call({ tool: tool.name, input: args }) })),
    }, { ...streams, serial: true, eof: 'drain', maxFrameBytes: 256 * 1024, idleMs: 86_400_000 }).run({});
  } finally { box.close(); }
}

export async function runMailbox({ client = 'cli' }: { client?: string }, options: Parameters<typeof loadMailboxStore>[0] = {}) {
  // Loaded before `install` too: registering a server that cannot start would only fail later.
  const { defaultPeerName } = await loadMailboxStore(options);
  if (client === 'install') return install();
  const name = process.env.JINI_PEER_NAME || defaultPeerName({ client, cwd: process.cwd() });
  await serveMailbox({ name, unique: !process.env.JINI_PEER_NAME });
}
