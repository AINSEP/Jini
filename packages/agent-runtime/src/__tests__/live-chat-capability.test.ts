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
      expect(modes[def.id]).toBe(def.resumesSessionViaCli ? 'resume/record-only' : 'none/record-only');
    }
  });

  it('binds the live launch slot (and its one-release alias) only to the stream-json transport', () => {
    for (const def of AGENT_DEFS) {
      const slots = strategiesForDef({ def });
      if (def.id === 'claude') {
        expect(slots.liveChatLaunch).toBe(warmClaudeLaunch);
        expect(slots.warmClaudeLaunch).toBe(warmClaudeLaunch);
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
