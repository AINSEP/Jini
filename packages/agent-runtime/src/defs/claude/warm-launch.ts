import { rmSync, writeFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';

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

/** Leaves room under the 260 character Windows path limit for what the CLI creates below the base. */
const WINDOWS_RUNTIME_TEMP_LIMIT = 160;

/** Only the exact private directory the executor creates on this platform may gate tools. */
function canonicalRuntimeTemp(path: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return /^\/(?:private\/)?var\/tmp\/jini-[a-zA-Z0-9]{6}$/.test(path);
  return path.length <= WINDOWS_RUNTIME_TEMP_LIMIT
    && /^[a-zA-Z]:\\(?:[^\\/:*?"<>|\p{Cc}]+\\)*AppData\\Local\\Temp\\jini-[a-zA-Z0-9]{6}$/u.test(path);
}

/** A deny hook that passes only while the owner marker exists. Windows uses PowerShell, which is
 * always there, rather than a POSIX shell that may not be installed. A hook that does not finish
 * must block the call, and PowerShell starts slowly, so it also gets longer. */
function ownerGuard(marker: string, platform: NodeJS.Platform) {
  if (platform !== 'win32') return { type: 'command', command: 'test -f ' + marker + ' || exit 2', timeout: 5 };
  // A profile folder can hold an apostrophe. PowerShell reads curly quotes as quotes too.
  const literal = marker.replace(/['\u2018-\u201b]/g, '$&$&');
  return { type: 'command', shell: 'powershell', timeout: 30, onFailure: 'block',
    command: "if (-not (Test-Path -LiteralPath '" + literal + "' -PathType Leaf)) { exit 2 }" };
}

function guardedArgs({ argv, mcpPath, guardHook }: {
  argv: readonly string[]; mcpPath: string | undefined; guardHook: ReturnType<typeof ownerGuard>;
}) {
  const args = withoutStaticMcp(argv, mcpPath);
  if (!args) return;
  if (!args.includes('--settings')) args.push('--settings', '{}');
  const index = args.indexOf('--settings');
  const settings = parseLaunchSettings(args[index + 1]);
  if (!settings) return;
  const hooks = guardableHooks(settings);
  if (!hooks) return;
  const guard = { hooks: [guardHook] };
  args[index + 1] = JSON.stringify({ ...settings, crossSessionInbound: 'accept',
    hooks: { ...hooks, PreToolUse: [guard, ...(hooks.PreToolUse ?? [])] } });
  return args;
}

/** An npm install on Windows names the CLI through a shim (`openclaude.cmd`). */
function isOpenClaude(command: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return posix.basename(command) === 'openclaude';
  return win32.basename(command).replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase() === 'openclaude';
}

/** The launch arguments minus the session selector, which differs between runs of one warm process. */
function withoutSessionSelector(args: readonly string[]): string[] {
  const comparable = [...args];
  const session = comparable.findIndex(arg => arg === '--resume' || arg === '--session-id');
  if (session >= 0) comparable.splice(session, 2);
  return comparable;
}

/** Why this command can not stay up at all, in plain words. */
function launchRefusal({ command, capabilities, runtimeTemp }: {
  command: string; capabilities: Record<string, boolean> | undefined; runtimeTemp: string | undefined;
}, platform: NodeJS.Platform): string | undefined {
  // Unknown capabilities (the probe failed) still try: a CLI without a flag exits before any prompt.
  const missing = capabilities ? [...(capabilities.sessionName ? [] : ['--name']),
    ...(capabilities.replayUserMessages ? [] : ['--replay-user-messages'])] : [];
  if (missing.length) return `the command line tool lacks the ${missing.join(' and ')} flag`;
  if (isOpenClaude(command, platform)) return 'the openclaude command line tool can not hold tool calls for approval';
  if (!runtimeTemp || !canonicalRuntimeTemp(runtimeTemp, platform)) return 'there is no usable private temporary folder for this answer';
}

/** Keep an independent deny gate in the launch settings. It is already closed before the
 * SDK hook handshake, and remains closed if an idle hook callback times out. Only the
 * executor's canonical private temp base may enter the shell command. */
export function warmClaudeLaunch({ command, argv, capabilities, runtimeTemp, name, mcpPath, refuse }: {
  command: string; argv: readonly string[]; capabilities: Record<string, boolean> | undefined;
  runtimeTemp: string | undefined; name: string; mcpPath: string | undefined;
  /** Told in plain words why this launch can not stay up. */
  refuse?: ((cause: string) => void) | undefined;
}, { platform = process.platform }: { platform?: NodeJS.Platform } = {}) {
  const unusable = launchRefusal({ command, capabilities, runtimeTemp }, platform);
  // `!runtimeTemp` is already a refusal; repeating it narrows the type.
  if (unusable !== undefined || !runtimeTemp) return void refuse?.(unusable!);
  const marker = runtimeTemp + '/owner-turn';
  const args = guardedArgs({ argv, mcpPath, guardHook: ownerGuard(marker, platform) });
  if (!args) return void refuse?.('the launch settings can not take the approval hook (hooks are disabled, or the settings are not inline JSON)');
  args.push('--name', name, '--replay-user-messages');
  return { args, comparable: withoutSessionSelector(args), setOwner({ active }: { active: boolean }) {
    if (active) writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
    else rmSync(marker, { force: true });
  } };
}
