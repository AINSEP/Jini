import type { ChildProcess } from 'node:child_process';
import type { BoundLiveTurn as RuntimeBoundLiveTurn, RuntimeLiveChatWire } from '@jini-ai/core/contracts/agents/live-chat-session';

export type LivePlatform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
export type LiveChatWire = RuntimeLiveChatWire<LivePlatform>;
export type BoundLiveTurn = RuntimeBoundLiveTurn<LivePlatform>;
export type LiveTurn = BoundLiveTurn['turn'];
