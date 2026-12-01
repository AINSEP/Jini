import type { RunProtocolEvent } from '@jini-ai/protocol';
import { expect, it, vi } from 'vitest';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createRunAudit } from '../tool-gaps.js';
import { fixture, gate } from './fixture.js';

it('unsubscribes a late stream binding after stop and ignores queued events', async () => {
  const f = fixture();
  const lifecycle = createRunLifecycle({ eventLog: f.eventLog }, { slowRunThresholdMs: null });
  const entered = gate();
  const ready = gate();
  const unsubscribe = vi.fn();
  let deliver!: (event: RunProtocolEvent) => void;
  vi.spyOn(lifecycle, 'stream').mockImplementation(async ({ runId, onEvent }) => {
    expect(runId).toBe('audit-run');
    deliver = onEvent;
    entered.release();
    await ready.promise;
    return { kind: 'ok', unsubscribe };
  });
  const onEnd = vi.fn();
  const audit = createRunAudit({ location: { runId: 'audit-run', site: 'site', chatId: 'chat', provider: 'agent' },
    identity: f.required.identity, lifecycle, conversations: f.conversations, reporter: f.diagnostics.reporter,
    redact: ({ text }) => text, onEnd });
  const binding = audit.subscribe({});
  await entered.promise;
  audit.stop({});
  ready.release();
  await binding;
  deliver({ kind: 'end', runId: 'audit-run', eventId: 'audit-run:1', opaqueCursor: '1', protocolVersion: 1, durability: 'durable', ts: 0,
    payload: { status: 'succeeded', code: 0, signal: null, resumable: false } });
  await audit.flush({});
  audit.stop({});
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(onEnd).not.toHaveBeenCalled();
  expect(f.gaps).toEqual([]);
});

it('reports the refused subscription kind instead of silently dropping the audit', async () => {
  const f = fixture();
  const lifecycle = createRunLifecycle({ eventLog: f.eventLog }, { slowRunThresholdMs: null });
  const audit = createRunAudit({ location: { runId: 'missing', site: 'site', chatId: 'chat', provider: 'agent' },
    identity: f.required.identity, lifecycle, conversations: f.conversations, reporter: f.diagnostics.reporter,
    redact: ({ text }) => text, onEnd: vi.fn() });
  await expect(audit.subscribe({})).rejects.toMatchObject({ name: 'AssistantHostError', message: 'Tool-gap subscription refused (unknown-run).' });
  expect(f.gaps).toEqual([]);
});
