import { describe, expect, it } from 'vitest';
import { resolveLiveChatCapability } from '@jini-ai/core/contracts/agents';
import { AGENT_DEFS } from '../registry.js';
import { strategiesForDef } from '../runtime-strategies.js';
import { warmClaudeLaunch } from '../defs/claude/warm-launch.js';

const ACP_CHAT_RUNTIMES: ReadonlySet<string> = new Set([
  'amr', 'antigravity', 'auggie', 'cline', 'cursor-agent', 'deepseek', 'devin', 'droid', 'goose', 'grok-build',
  'hermes', 'kilo', 'kimi', 'kiro', 'mimo', 'opencode', 'qoder', 'qwen', 'reasonix', 'trae-cli', 'vibe',
]);

// Design 2026-12-14 §12/§13: only a transport that can disable every tool for one turn may answer peers.
// S0 found Codex app-server, ACP and pi auto-approve tools, so every def but Claude is record-only.
describe('live-chat capability for every registered def', () => {
  it('lists each def’s transport and peer mode, with only Claude gated', () => {
    const modes = Object.fromEntries(AGENT_DEFS.map(def => {
      const { transport, peerTurns } = resolveLiveChatCapability({ def });
      return [def.id, `${transport}/${peerTurns}`];
    }));
    expect(Object.entries(modes).filter(([, mode]) => mode.endsWith('/gated'))).toEqual([['claude', 'claude-stream-json/gated']]);
    expect(Object.keys(modes).filter(id => modes[id] === 'acp/record-only').sort()).toEqual([...ACP_CHAT_RUNTIMES].sort());
    expect(Object.keys(modes).filter(id => modes[id] === 'stdio-stream-json/record-only').sort()).toEqual(['amp', 'codebuddy']);
    expect(Object.keys(modes).filter(id => modes[id] === 'pi-rpc/record-only')).toEqual(['pi']);
    for (const def of AGENT_DEFS) {
      if (ACP_CHAT_RUNTIMES.has(def.id) || ['amp', 'claude', 'codebuddy', 'pi'].includes(def.id)) continue;
      if (def.id === 'codex') expect(modes[def.id]).toBe('codex-app-server/record-only');
      else expect(modes[def.id]).toBe(def.resumesSessionViaCli ? 'resume/record-only' : 'none/record-only');
    }
  });

  it('binds live launchers for supported definitions (stream-json, ACP, pi and Codex app-server) and only Claude retains its historical alias', () => {
    for (const def of AGENT_DEFS) {
      const slots = strategiesForDef({ def });
      expect(slots.warmClaudeLaunch).toBe(def.id === 'claude' ? warmClaudeLaunch : undefined);
      if (def.id === 'claude') {
        expect(slots.liveChatLaunch).toBe(warmClaudeLaunch);
        continue;
      }
      const supported = ACP_CHAT_RUNTIMES.has(def.id) || ['amp', 'codebuddy', 'codex', 'pi'].includes(def.id);
      if (supported) {
        expect(typeof slots.liveChatLaunch).toBe('function');
        expect(slots.liveChatWire?.accepts({ format: def.streamFormat, prompt: def.promptInputFormat })).toBe(true);
      } else {
        expect(slots.liveChatLaunch).toBeUndefined();
        expect(slots.liveChatWire).toBeUndefined();
      }
    }
  });

  it('derives a capability for a def that declares none, and never derives gated', () => {
    expect(resolveLiveChatCapability({ def: {} })).toEqual({ transport: 'none', peerTurns: 'record-only' });
    expect(resolveLiveChatCapability({ def: { resumesSessionViaCli: true } })).toEqual({ transport: 'resume', peerTurns: 'record-only' });
    const declared = { transport: 'acp', peerTurns: 'record-only' } as const;
    expect(resolveLiveChatCapability({ def: { liveChat: declared } })).toBe(declared);
  });
});

describe('warm launch settings', () => {
  const launch = (argv: string[]) => warmClaudeLaunch({ argv, command: 'claude', runtimeTemp: '/var/tmp/jini-Abcd12',
    capabilities: { sessionName: true, replayUserMessages: true }, name: 'chat', mcpPath: undefined }, { platform: 'linux' });

  it('injects guarded inline settings when the CLI received none', () => {
    const { args } = launch(['--print'])!;
    expect(args.slice(0, 2)).toEqual(['--print', '--settings']);
    expect(JSON.parse(args[2]!)).toEqual({ crossSessionInbound: 'accept', hooks: { PreToolUse: [
      { hooks: [{ type: 'command', command: 'test -f /var/tmp/jini-Abcd12/owner-turn || exit 2', timeout: 5 }] },
    ] } });
    expect(args.slice(3)).toEqual(['--name', 'chat', '--replay-user-messages']);
  });

  it.each(['settings.json', '{broken', '{"hooks":{"PreToolUse":42}}', '{"hooks":"invalid"}'])(
    'leaves %s unchanged for a one-shot launch', settings => {
      const argv = ['--settings', settings];
      expect(launch(argv)).toBeUndefined();
      expect(argv).toEqual(['--settings', settings]);
    });
});

describe('warm launch on Windows', () => {
  const launch = (runtimeTemp: string, platform: NodeJS.Platform = 'win32') => warmClaudeLaunch({ argv: ['--print'],
    command: 'claude.exe', runtimeTemp, capabilities: { sessionName: true, replayUserMessages: true }, name: 'chat',
    mcpPath: undefined }, { platform });
  const base = (user: string) => `C:\\Users\\${user}\\AppData\\Local\\Temp\\jini-Abcd12`;

  it('gates tools with a PowerShell hook that blocks when it can not finish', () => {
    const { args } = launch(base("Jo O'Brien"))!;
    expect(JSON.parse(args[2]!).hooks.PreToolUse).toEqual([{ hooks: [{ type: 'command', shell: 'powershell',
      timeout: 30, onFailure: 'block',
      command: `if (-not (Test-Path -LiteralPath '${base("Jo O''Brien")}/owner-turn' -PathType Leaf)) { exit 2 }` }] }]);
    expect(args.slice(3)).toEqual(['--name', 'chat', '--replay-user-messages']);
  });

  it.each([
    ['outside the profile temp', 'C:\\Windows\\Temp\\jini-Abcd12'],
    ['not the created name', `${base('owner')}x`],
    ['a network share', '\\\\server\\share\\AppData\\Local\\Temp\\jini-Abcd12'],
    ['a Unix path', '/var/tmp/jini-Abcd12'],
    ['too long', base('u'.repeat(130))],
  ])('leaves a directory that is %s one-shot', (_why, path) => {
    expect(launch(path)).toBeUndefined();
  });

  it.each(['C:\\npm\\openclaude.cmd', 'C:\\bin\\OpenClaude.exe'])('keeps the fork at %s one-shot', command => {
    expect(warmClaudeLaunch({ argv: ['--print'], command, runtimeTemp: base('owner'),
      capabilities: { sessionName: true, replayUserMessages: true }, name: 'chat', mcpPath: undefined },
      { platform: 'win32' })).toBeUndefined();
  });

  it('does not accept a Windows directory on another platform', () => {
    expect(launch(base('owner'), 'linux')).toBeUndefined();
  });
});
