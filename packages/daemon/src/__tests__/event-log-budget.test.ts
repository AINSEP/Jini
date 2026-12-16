import { describe, expect, it } from 'vitest';
import type { EventLogEntry } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../event-log.js';
import { DEFAULT_MAX_EVENT_LOG_BYTES, DEFAULT_MAX_EVENT_LOG_BYTES_PER_RUN, SLIM_TEXT_MAX_CHARS, estimatePayloadBytes } from '../event-log-budget.js';

const image = (chars: number) => ({ type: 'image', mimeType: 'image/png', data: 'A'.repeat(chars) });
const shot = (id: string, chars: number) => ({ type: 'tool_result', toolUseId: id, content: '{"content":[]}', media: [image(chars)] });

async function entries(log: ReturnType<typeof createInMemoryEventLog>, runId: string): Promise<readonly EventLogEntry[]> {
  const replay = await log.replay({ runId, afterCursor: null });
  if (replay.kind !== 'ok') throw new Error(replay.kind);
  return replay.entries;
}

const size = (list: readonly EventLogEntry[]) => list.reduce((sum, entry) => sum + estimatePayloadBytes(entry.data), 0);

describe('in-memory event log byte budget', () => {
  it('defaults to 32 MiB per run and 128 MiB in all', () => {
    expect(DEFAULT_MAX_EVENT_LOG_BYTES_PER_RUN).toBe(32 * 1024 * 1024);
    expect(DEFAULT_MAX_EVENT_LOG_BYTES).toBe(128 * 1024 * 1024);
  });

  it('under budget keeps every payload as appended', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 10_000 });
    await log.append({ runId: 'r', event: 'agent', data: shot('a', 1000) });
    expect((await entries(log, 'r'))[0]!.data).toEqual(shot('a', 1000));
  });

  it('over the per-run budget removes the oldest images first, with a marker; text and tool ids stay', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 25_000 });
    await log.append({ runId: 'r', event: 'agent', data: { type: 'text_delta', delta: 'Looking at the page.' } });
    for (const id of ['a', 'b', 'c']) await log.append({ runId: 'r', event: 'agent', data: shot(id, 10_000) });
    const list = await entries(log, 'r');
    expect(list.map(entry => entry.id)).toEqual(['1', '2', '3', '4']);
    expect(list[0]!.data).toEqual({ type: 'text_delta', delta: 'Looking at the page.' });
    expect(list[1]!.data).toEqual({ type: 'tool_result', toolUseId: 'a', content: `{"content":[]}\n[jini: 1 image (${estimatePayloadBytes([image(10_000)])} bytes) removed from the live run log to keep it within its 25000-byte budget. A copy the host saved while the run streamed still has them.]` });
    expect(list[2]!.data).toEqual(shot('b', 10_000));
    expect(list[3]!.data).toEqual(shot('c', 10_000));
    expect(size(list)).toBeLessThanOrEqual(25_000);
  });

  it('never mutates an entry already handed out', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 15_000 });
    const first = await log.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) });
    const held = (await entries(log, 'r'))[0]!;
    await log.append({ runId: 'r', event: 'agent', data: shot('b', 10_000) });
    expect(first.data).toEqual(shot('a', 10_000));
    expect(held.data).toEqual(shot('a', 10_000));
    expect((await entries(log, 'r'))[0]!.data).not.toHaveProperty('media');
  });

  it('cuts long tool and diagnostic text only after every image is gone, and leaves conversation text whole', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 60_000 });
    const prose = 'p'.repeat(40_000);
    await log.append({ runId: 'r', event: 'agent', data: { type: 'text_delta', delta: prose } });
    await log.append({ runId: 'r', event: 'stderr', data: { chunk: 'e'.repeat(30_000) } });
    await log.append({ runId: 'r', event: 'agent', data: { type: 'tool_use', id: 't', name: 'Write', input: { path: 'a.txt', text: 'w'.repeat(30_000) } } });
    await log.append({ runId: 'r', event: 'agent', data: shot('s', 20_000) });
    const list = await entries(log, 'r');
    expect(list[0]!.data).toEqual({ type: 'text_delta', delta: prose });
    expect(list[1]!.data).toEqual({ chunk: `${'e'.repeat(SLIM_TEXT_MAX_CHARS)}\n[jini: cut in the live run log to stay within its byte budget; kept ${SLIM_TEXT_MAX_CHARS} of 30000 characters]` });
    expect(list[2]!.data).toEqual({ type: 'tool_use', id: 't', name: 'Write', input: { path: 'a.txt', text: `${'w'.repeat(1024)}… [jini: cut in the live run log to stay within its byte budget; kept 1024 of 30000 characters]` } });
    expect(list[3]!.data).not.toHaveProperty('media');
  });

  it('keeps a run that is all conversation text, even past its budget', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 1_000 });
    for (let i = 0; i < 5; i += 1) await log.append({ runId: 'r', event: 'agent', data: { type: 'text_delta', delta: 'x'.repeat(500) } });
    expect((await entries(log, 'r')).map(entry => (entry.data as { delta: string }).delta.length)).toEqual([500, 500, 500, 500, 500]);
  });

  it('over the whole-log budget slims ended runs before the live one', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: null, maxTotalBytes: 30_000, terminalRetentionMs: null });
    await log.append({ runId: 'old', event: 'agent', data: shot('o', 10_000) });
    await log.append({ runId: 'old', event: 'end', data: { status: 'succeeded' } });
    await log.append({ runId: 'live', event: 'agent', data: shot('l1', 10_000) });
    await log.append({ runId: 'live', event: 'agent', data: shot('l2', 10_000) });
    expect((await entries(log, 'old'))[0]!.data).not.toHaveProperty('media');
    expect((await entries(log, 'live')).map(entry => entry.data)).toEqual([shot('l1', 10_000), shot('l2', 10_000)]);
  });

  it('null budgets keep every byte', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: null, maxTotalBytes: null });
    for (const id of ['a', 'b']) await log.append({ runId: 'r', event: 'agent', data: shot(id, 100_000) });
    expect((await entries(log, 'r')).map(entry => entry.data)).toEqual([shot('a', 100_000), shot('b', 100_000)]);
  });

  it('a dedupe hit returns the slimmed entry the log now holds', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 15_000 });
    await log.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) }, { dedupeKey: 'k' });
    await log.append({ runId: 'r', event: 'agent', data: shot('b', 10_000) });
    const again = await log.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) }, { dedupeKey: 'k' });
    expect(again.data).not.toHaveProperty('media');
    expect(again.id).toBe('1');
  });

  it('frees the budget of entries evicted by maxEntriesPerRun and of dropped runs', async () => {
    const log = createInMemoryEventLog({}, { maxEntriesPerRun: 1, maxBytesPerRun: null, maxTotalBytes: 25_000 });
    await log.append({ runId: 'a', event: 'agent', data: shot('a1', 10_000) });
    await log.append({ runId: 'a', event: 'agent', data: shot('a2', 10_000) });
    await log.drop({ runId: 'a' });
    await log.append({ runId: 'b', event: 'agent', data: shot('b1', 10_000) });
    await log.append({ runId: 'b2', event: 'agent', data: shot('b2', 10_000) });
    expect((await entries(log, 'b'))[0]!.data).toEqual(shot('b1', 10_000));
    expect((await entries(log, 'b2'))[0]!.data).toEqual(shot('b2', 10_000));
  });

  it('frees the budget of a compacted ended run', async () => {
    const timers: Array<() => void> = [];
    const scheduler = { schedule: ({ callback }: { callback: () => void }) => { timers.push(callback); return () => {}; } };
    const log = createInMemoryEventLog({}, { maxBytesPerRun: null, maxTotalBytes: 25_000, terminalRetentionMs: 1, scheduler: scheduler as never });
    await log.append({ runId: 'a', event: 'agent', data: shot('a1', 20_000) });
    await log.append({ runId: 'a', event: 'end', data: { status: 'succeeded' } });
    timers.forEach(run => run());
    await log.append({ runId: 'b', event: 'agent', data: shot('b1', 20_000) });
    expect((await entries(log, 'b'))[0]!.data).toEqual(shot('b1', 20_000));
  });
});
