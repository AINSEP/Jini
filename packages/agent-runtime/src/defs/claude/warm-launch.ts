import { rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

function withoutStaticMcp(argv: readonly string[], mcpPath: string | undefined): string[] | undefined {
  const args = [...argv];
  if (!mcpPath) return args;
  // A static entry would shadow the SDK server set and pin the first run's bearer.
  const index = args.indexOf(mcpPath);
  if (index < 1 || args[index - 1] !== '--mcp-config') return;
  args.splice(index - 1, 2);
  return args;
}

function parseLaunchSettings(raw: string | undefined): Record<string, any> | undefined {
  // A settings file cannot be merged safely here. Leave that launch one-shot.
  if (!raw?.trim().startsWith('{')) return;
  try { return JSON.parse(raw); }
  catch { return; }
}

function guardableHooks(settings: Record<string, any>): Record<string, any> | undefined {
  if (settings.disableAllHooks || (settings.crossSessionInbound && settings.crossSessionInbound !== 'accept')) return;
  const hooks = settings.hooks ?? {};
  if (typeof hooks !== 'object' || Array.isArray(hooks)
    || (hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse))) return;
  return hooks;
}

function guardedArgs({ argv, mcpPath, marker }: {
  argv: readonly string[]; mcpPath: string | undefined; marker: string;
}) {
  const args = withoutStaticMcp(argv, mcpPath);
  if (!args) return;
  if (!args.includes('--settings')) args.push('--settings', '{}');
  const index = args.indexOf('--settings');
  const settings = parseLaunchSettings(args[index + 1]);
  if (!settings) return;
  const hooks = guardableHooks(settings);
  if (!hooks) return;
  const guard = { hooks: [{ type: 'command', command: 'test -f ' + marker + ' || exit 2', timeout: 5 }] };
  args[index + 1] = JSON.stringify({ ...settings, crossSessionInbound: 'accept',
    hooks: { ...hooks, PreToolUse: [guard, ...(hooks.PreToolUse ?? [])] } });
  return args;
}

/** Keep an independent deny gate in the launch settings. It is already closed before the
 * SDK hook handshake, and remains closed if an idle hook callback times out. Only the
 * executor's canonical private temp base may enter the shell command. */
export function warmClaudeLaunch({ command, argv, capabilities, runtimeTemp, name, mcpPath }: {
  command: string; argv: readonly string[]; capabilities: Record<string, boolean> | undefined;
  runtimeTemp: string | undefined; name: string; mcpPath: string | undefined;
}) {
  if (!capabilities?.sessionName || !capabilities.replayUserMessages || basename(command) === 'openclaude'
    || !runtimeTemp || !/^\/(?:private\/)?var\/tmp\/jini-[a-zA-Z0-9]{6}$/.test(runtimeTemp)) return;
  const marker = runtimeTemp + '/owner-turn';
  const args = guardedArgs({ argv, mcpPath, marker });
  if (!args) return;
  args.push('--name', name, '--replay-user-messages');
  const comparable = [...args];
  const session = comparable.findIndex(arg => arg === '--resume' || arg === '--session-id');
  if (session >= 0) comparable.splice(session, 2);
  return { args, comparable, setOwner({ active }: { active: boolean }) {
    if (active) writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
    else rmSync(marker, { force: true });
  } };
}
