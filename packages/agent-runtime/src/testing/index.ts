import { fileURLToPath } from 'node:url';

export type LiveFixtureEngine = 'claude' | 'codex';
export type LiveFixtureOperation =
  | { kind: 'command'; command: string }
  | { kind: 'delete'; path: string; via?: 'shell' | 'native' };

export interface LiveFixtureReply {
  text: string;
  operations?: readonly LiveFixtureOperation[];
}

export const LIVE_FIXTURE_SCRIPT_ENV = 'JINI_LIVE_FIXTURE_SCRIPT';

/**
 * Resolve an executable stand-in for the live agent. Hosts can pass `path` as a CLI
 * override on POSIX, or use the portable Node command and arguments at a spawn port.
 */
export function liveAgentFixture({ engine, replies = [] }: {
  engine: LiveFixtureEngine;
  replies?: readonly LiveFixtureReply[];
}) {
  const path = fileURLToPath(new URL(engine === 'claude' ? '../bin/live-fixture-claude.js' : '../bin/live-fixture-codex.js', import.meta.url));
  return { path, command: process.execPath, args: [path], env: { [LIVE_FIXTURE_SCRIPT_ENV]: JSON.stringify(replies) } };
}
