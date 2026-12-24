import { describe, expect, it } from 'vitest';
import { buildTranscript, dedupeToolUsesById, deriveToolStatus, isTerminalRunStatus, splitOnQuestionForms, stripArtifact, historyForTranscript, type ChatMessage, type ChatRunStatus } from '../index.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

describe('@jini-ai/chat/core barrel', () => {
  it('re-exports the full public surface from a single entry point', () => {
    expect(typeof stripArtifact).toBe('function');
    expect(typeof dedupeToolUsesById).toBe('function');
    expect(typeof deriveToolStatus).toBe('function');
    expect(typeof splitOnQuestionForms).toBe('function');
    expect(typeof buildTranscript).toBe('function');
  });

  it('assembles a realistic run end-to-end: events accumulate onto a message, then feed a transcript', () => {
    const events: AgentEvent[] = [
      { kind: 'status', label: 'started' },
      { kind: 'tool_use', id: 'tu_1', name: 'Read', input: { path: 'README.md' } },
      { kind: 'tool_result', toolUseId: 'tu_1', content: 'contents', isError: false },
      { kind: 'text', text: 'Here is a summary.' },
      { kind: 'usage', inputTokens: 120, outputTokens: 40 },
      { kind: 'ext', name: 'host.customThing', data: { anything: true } },
    ];
    const message: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Here is a summary.',
      agentId: 'agent-x',
      events,
      runStatus: 'succeeded',
    };
    const status: ChatRunStatus = message.runStatus ?? 'queued';
    expect(isTerminalRunStatus({ status })).toBe(true);
    expect(dedupeToolUsesById({ events: events })).toHaveLength(events.length); // no duplicates present

    const history: ChatMessage[] = [{ id: 'u1', role: 'user', content: 'summarize the readme' }, message];
    expect(buildTranscript({ history: history })).toBe('## user\nsummarize the readme\n\n## assistant\nHere is a summary.');
  });

  it('CHAT_RUN_STATUSES/isTerminalRunStatus agree on which states are terminal', () => {
    expect(isTerminalRunStatus({ status: 'queued' })).toBe(false);
    expect(isTerminalRunStatus({ status: 'running' })).toBe(false);
    expect(isTerminalRunStatus({ status: 'succeeded' })).toBe(true);
    expect(isTerminalRunStatus({ status: 'failed' })).toBe(true);
    expect(isTerminalRunStatus({ status: 'canceled' })).toBe(true);
    expect(isTerminalRunStatus({ status: undefined })).toBe(false);
  });
});

it('exports the history filter a transcript is built from', () => {
  const failed: ChatMessage = { id: 'a', role: 'assistant', content: '', runStatus: 'failed' };
  const user: ChatMessage = { id: 'u', role: 'user', content: 'q' };
  expect(historyForTranscript({ history: [user, failed] })).toEqual([user]);
});
