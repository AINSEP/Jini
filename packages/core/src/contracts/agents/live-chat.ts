/**
 * "Always on" chat capability (design 2026-12-14 §12): how a runtime keeps a chat's agent up
 * between turns, and how a peer's message is handled.
 */

/** How the process stays up between turns. `resume`: no process between turns, the CLI resumes its own session.
 * `none`: no process and no native resume. The other values name a live wire protocol. */
export type LiveChatTransport = 'claude-stream-json' | 'stdio-stream-json' | 'codex-app-server' | 'acp' | 'pi-rpc' | 'resume' | 'none';

/** `gated`: the agent answers a peer with every tool disabled for that turn.
 * `record-only`: the peer's message is saved and delivered into the owner's next turn; the agent never answers on its own. */
export type LiveChatPeerTurns = 'gated' | 'record-only';

export interface LiveChatCapability {
  readonly transport: LiveChatTransport;
  readonly peerTurns: LiveChatPeerTurns;
  /** Rebuilds argv when the live mode uses ACP and the one-shot CLI uses a different protocol. */
  /** Flag selecting JSONL stdin when the one-shot CLI reads plain stdin. */
  readonly streamInputFlag?: string;
  readonly acpArgs?: (argv: readonly string[]) => string[];
}

/**
 * A def's live-chat capability, declared or derived. Never `gated` unless declared.
 * @complexity O(1). @overallScore 100
 * @example resolveLiveChatCapability({ def: { resumesSessionViaCli: true } }) // { transport: 'resume', peerTurns: 'record-only' }
 */
export function resolveLiveChatCapability({ def }: { def: { readonly liveChat?: LiveChatCapability; readonly resumesSessionViaCli?: boolean } }): LiveChatCapability {
  if (def.liveChat) return def.liveChat;
  return { transport: def.resumesSessionViaCli ? 'resume' : 'none', peerTurns: 'record-only' };
}
