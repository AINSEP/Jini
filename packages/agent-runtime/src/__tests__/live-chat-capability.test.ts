import { describe, expect, it } from 'vitest';
import { resolveLiveChatCapability } from '@jini-ai/core/contracts/agents';
import { AGENT_DEFS } from '../registry.js';
import { strategiesForDef } from '../runtime-strategies.js';
import { warmClaudeLaunch } from '../defs/claude/warm-launch.js';

// Design 2026-12-14 §12/§13: only a transport that can disable every tool for one turn may answer peers.
// S0 found Codex app-server, ACP and pi auto-approve tools, so every def but Claude is record-only.
describe('live-chat capability for every registered def', () => {
  it('lists each def’s transport and peer mode, with only Claude gated', () => {
    const modes = Object.fromEntries(AGENT_DEFS.map(def => {
      const { transport, peerTurns } = resolveLiveChatCapability({ def });
      return [def.id, `${transport}/${peerTurns}`];
    }));
    expect(Object.entries(modes).filter(([, mode]) => mode.endsWith('/gated'))).toEqual([['claude', 'claude-stream-json/gated']]);
    for (const def of AGENT_DEFS) {
      if (def.id === 'claude') continue;
      if (def.liveChat?.transport === 'acp') { expect(modes[def.id]).toBe('acp/record-only'); continue; }
      if (def.liveChat?.transport === 'stdio-stream-json') { expect(modes[def.id]).toBe('stdio-stream-json/record-only'); continue; }
      if (def.id === 'pi') { expect(modes.pi).toBe('pi-rpc/record-only'); continue; }
      expect(modes[def.id]).toBe(def.resumesSessionViaCli ? 'resume/record-only' : 'none/record-only');
    }
  });

  it('binds the live launch slot (and its one-release alias) according to the declared transport', () => {
    for (const def of AGENT_DEFS) {
      const slots = strategiesForDef({ def });
      if (def.id === 'claude') {
        expect(slots.liveChatLaunch).toBe(warmClaudeLaunch);
        expect(slots.warmClaudeLaunch).toBe(warmClaudeLaunch);
      } else if (def.liveChat?.transport === 'acp') {
        expect(slots.liveChatWire?.accepts({ format: 'acp-json-rpc', prompt: undefined })).toBe(true);
        expect(slots.warmClaudeLaunch).toBeUndefined();
      } else if (def.liveChat?.transport === 'stdio-stream-json') {
        expect(slots.liveChatWire?.accepts({ format: 'claude-stream-json', prompt: def.promptInputFormat })).toBe(true);
        expect(slots.warmClaudeLaunch).toBeUndefined();
      } else if (def.id === 'pi') {
        expect(slots.liveChatLaunch?.({ command: 'pi', argv: ['--mode', 'rpc'], name: 'chat', capabilities: undefined, runtimeTemp: undefined, mcpPath: undefined })?.args)
          .toEqual(['--mode', 'rpc']);
        expect(slots.liveChatWire?.accepts({ format: 'pi-rpc', prompt: undefined })).toBe(true);
        expect(slots.warmClaudeLaunch).toBeUndefined();
      } else {
        expect(slots.liveChatLaunch).toBeUndefined();
        expect(slots.warmClaudeLaunch).toBeUndefined();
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
    capabilities: { sessionName: true, replayUserMessages: true }, name: 'chat', mcpPath: undefined });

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
