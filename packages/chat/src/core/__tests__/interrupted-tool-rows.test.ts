import { describe, expect, it } from 'vitest';
import { failedToolCallCount } from '../failed-tool-calls.js';
import { foldDelegatedWrapperCalls } from '../tool-events.js';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';

const use = (id: string, name: string, input: unknown): AgentEvent => ({ kind: 'tool_use', id, name, input });
const failed = (toolUseId: string): AgentEvent => ({ kind: 'tool_result', toolUseId, content: 'boom', isError: true });
const rows = (events: AgentEvent[]) => events.flatMap(event => event.kind === 'tool_use' ? [event.id] : []);
const gateway = (id: string, toolId: string, input: unknown) => use(id, 'mcp__jini__execute_delegated_tool', { toolId, input });

describe('an interrupted turn whose CLI never reported its wrapper call', () => {
  it('shows one row for a delegated call that failed at the bridge', () => {
    const events = [gateway('cli', 'page_get', { id: 1 }), use('bridge', 'page_get', { id: 1 }), failed('bridge')];
    expect(rows(foldDelegatedWrapperCalls({ events }))).toEqual(['bridge']);
    expect(failedToolCallCount({ events })).toBe(1);
  });

  it('shows one row for a direct MCP call that failed at the bridge', () => {
    const events = [use('cli', 'mcp__jini__theme_read_file', { path: 'a' }), use('bridge', 'theme_read_file', { path: 'a' }), failed('bridge')];
    expect(rows(foldDelegatedWrapperCalls({ events }))).toEqual(['bridge']);
  });

  it('leaves the failed row to a wrapper that did report it', () => {
    const events = [
      gateway('stopped', 'page_get', { id: 1 }), gateway('answered', 'page_get', { id: 1 }),
      use('bridge', 'page_get', { id: 1 }), failed('bridge'), failed('answered'),
    ];
    expect(rows(foldDelegatedWrapperCalls({ events }))).toEqual(['stopped', 'bridge']);
  });
});

describe('a call that never got a result, once the run has ended', () => {
  it('does not stand in for a successful retry of an earlier failure', () => {
    const events = [use('first', 'page_update', { id: 1 }), failed('first'), use('second', 'page_update', { id: 1 })];
    expect(failedToolCallCount({ events })).toBe(1);
  });

  it('is not counted as a failure itself', () => {
    expect(failedToolCallCount({ events: [use('only', 'page_update', { id: 1 })] })).toBe(0);
  });

  it('still lets a retry that succeeded clear the failure', () => {
    const events: AgentEvent[] = [use('first', 'page_update', { id: 1 }), failed('first'), use('second', 'page_update', { id: 1 }),
      { kind: 'tool_result', toolUseId: 'second', content: 'ok', isError: false }];
    expect(failedToolCallCount({ events })).toBe(0);
  });
});
