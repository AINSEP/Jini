import type { ChildProcess } from 'node:child_process';
import type { RuntimeLiveChatWire } from '@jini-ai/core/contracts/agents/live-chat-session';

export type LivePlatform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
export type LiveChatWire = RuntimeLiveChatWire<LivePlatform>;
