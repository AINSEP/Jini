import { describe, expect, it } from 'vitest';
import type { EventLogEntry } from '@jini-ai/protocol';
import { createInMemoryEventLog, type EventLogBudgetReport } from '../event-log.js';
import { SUGGESTED_MAX_EVENT_LOG_BYTES, SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN, SLIM_TEXT_MAX_CHARS, estimatePayloadBytes } from '../event-log-budget.js';

const image = (chars: number) => ({ type: 'image', mimeType: 'image/png', data: 'A'.repeat(chars) });
const shot = (id: string, chars: number) => ({ type: 'tool_result', toolUseId: id, content: '{"content":[]}', media: [image(chars)] });
const END = { event: 'end', data: { status: 'succeeded' } } as const;
const CUT = "cut in this ended run's log to stay within its byte budget";

async function entries(log: ReturnType<typeof createInMemoryEventLog>, runId: string, afterCursor: string | null = null): Promise<readonly EventLogEntry[]> {
  const replay = await log.replay({ runId, afterCursor });
  if (replay.kind !== 'ok') throw new Error(replay.kind);
  return replay.entries;
}

const size = (list: readonly EventLogEntry[]) => list.reduce((sum, entry) => sum + estimatePayloadBytes(entry.data), 0);

describe('in-memory event log byte budget', () => {
  it('is off by default; the suggested opt-in values are 32 MiB per run and 128 MiB in all', async () => {
    expect(SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN).toBe(32 * 1024 * 1024);
    expect(SUGGESTED_MAX_EVENT_LOG_BYTES).toBe(128 * 1024 * 1024);
    const log = createInMemoryEventLog({}, { terminalRetentionMs: null });
    for (let i = 0; i < 40; i += 1) await log.append({ runId: 'r', event: 'agent', data: shot(`s${i}`, 1_000_000) });
    await log.append({ runId: 'r', ...END });
    const list = await entries(log, 'r');
    expect(list.slice(0, 40).map(entry => entry.data)).toEqual(Array.from({ length: 40 }, (_, i) => shot(`s${i}`, 1_000_000)));
  });

  it('never slims a live run: a reconnect with no cursor gets every image and every full text', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 25_000, maxTotalBytes: 25_000 });
    await log.append({ runId: 'r', event: 'stdout', data: { chunk: 'o'.repeat(30_000) } });
    for (let i = 0; i < 20; i += 1) await log.append({ runId: 'r', event: 'agent', data: shot(`s${i}`, 10_000) });
    const list = await entries(log, 'r', null);
    expect(list[0]!.data).toEqual({ chunk: 'o'.repeat(30_000) });
    expect(list.slice(1).map(entry => entry.data)).toEqual(Array.from({ length: 20 }, (_, i) => shot(`s${i}`, 10_000)));
  });

  it('slims a run over its budget when it ends: the oldest images first, with a marker; text and tool ids stay', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 25_000, terminalRetentionMs: null });
    await log.append({ runId: 'r', event: 'agent', data: { type: 'text_delta', delta: 'Looking at the page.' } });
    for (const id of ['a', 'b']) await log.append({ runId: 'r', event: 'agent', data: shot(id, 10_000) });
    await log.append({ runId: 'r', event: 'agent', data: shot('c', 10_000) });
    expect((await entries(log, 'r')).map(entry => entry.data)).toEqual([{ type: 'text_delta', delta: 'Looking at the page.' }, shot('a', 10_000), shot('b', 10_000), shot('c', 10_000)]);
    await log.append({ runId: 'r', ...END });
    const list = await entries(log, 'r');
    expect(list.map(entry => entry.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(list[0]!.data).toEqual({ type: 'text_delta', delta: 'Looking at the page.' });
    expect(list[1]!.data).toEqual({ type: 'tool_result', toolUseId: 'a', content: `{"content":[]}\n[jini: 1 image (${estimatePayloadBytes([image(10_000)])} bytes) removed from this ended run's log to keep it within its 25000-byte budget. A copy the host saved while the run streamed still has them.]` });
    expect(list[2]!.data).toEqual(shot('b', 10_000));
    expect(list[3]!.data).toEqual(shot('c', 10_000));
    expect(size(list)).toBeLessThanOrEqual(25_000);
  });

  it('never mutates an entry already handed out', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 15_000, terminalRetentionMs: null });
    const first = await log.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) });
    await log.append({ runId: 'r', event: 'agent', data: shot('b', 10_000) });
    const held = (await entries(log, 'r'))[0]!;
    await log.append({ runId: 'r', ...END });
    expect(first.data).toEqual(shot('a', 10_000));
    expect(held.data).toEqual(shot('a', 10_000));
    expect((await entries(log, 'r'))[0]!.data).not.toHaveProperty('media');
  });

  it('removes only inline pixels from a result, keeping references to images saved in the host store', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 15_000, terminalRetentionMs: null });
    const reference = { type: 'image', mimeType: 'image/png', url: '/api/runs/r/media/0f8fad5b-d9cb-469f-a165-70867728950e.png', byteLength: 900_000 };
    await log.append({ runId: 'r', event: 'agent', data: { ...shot('a', 10_000), media: [reference, image(10_000)] } });
    await log.append({ runId: 'r', event: 'agent', data: { type: 'tool_result', toolUseId: 'b', content: 'ok', media: [reference] } });
    await log.append({ runId: 'r', event: 'agent', data: shot('c', 10_000) });
    await log.append({ runId: 'r', ...END });
    const [first, second, third] = (await entries(log, 'r')).map((entry) => entry.data as { media?: unknown[]; content: string });
    expect(first!.media).toEqual([reference]);
    expect(first!.content).toContain('1 image (');
    expect(second).toEqual({ type: 'tool_result', toolUseId: 'b', content: 'ok', media: [reference] });
    // Oldest first: slimming the first result already brought the run under budget.
    expect(third).toEqual(shot('c', 10_000));
  });

  it('cuts long tool and diagnostic text only after every image is gone, and leaves conversation text whole', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 60_000, terminalRetentionMs: null });
    const prose = 'p'.repeat(40_000);
    await log.append({ runId: 'r', event: 'agent', data: { type: 'text_delta', delta: prose } });
    await log.append({ runId: 'r', event: 'stderr', data: { chunk: 'e'.repeat(30_000) } });
    await log.append({ runId: 'r', event: 'agent', data: { type: 'tool_use', id: 't', name: 'Write', input: { path: 'a.txt', text: 'w'.repeat(30_000) } } });
    await log.append({ runId: 'r', event: 'agent', data: shot('s', 20_000) });
    await log.append({ runId: 'r', ...END });
    const list = await entries(log, 'r');
    expect(list[0]!.data).toEqual({ type: 'text_delta', delta: prose });
    expect(list[1]!.data).toEqual({ chunk: `${'e'.repeat(SLIM_TEXT_MAX_CHARS)}\n[jini: ${CUT}; kept ${SLIM_TEXT_MAX_CHARS} of 30000 characters]` });
    expect(list[2]!.data).toEqual({ type: 'tool_use', id: 't', name: 'Write', input: { path: 'a.txt', text: `${'w'.repeat(1024)}… [jini: ${CUT}; kept 1024 of 30000 characters]` } });
    expect(list[3]!.data).not.toHaveProperty('media');
  });

  it('keeps an ended run that is all conversation text, even past its budget', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 1_000, terminalRetentionMs: null });
    for (let i = 0; i < 5; i += 1) await log.append({ runId: 'r', event: 'agent', data: { type: 'text_delta', delta: 'x'.repeat(500) } });
    await log.append({ runId: 'r', ...END });
    expect((await entries(log, 'r')).slice(0, 5).map(entry => (entry.data as { delta: string }).delta.length)).toEqual([500, 500, 500, 500, 500]);
  });

  it('over the whole-log budget slims ended runs and never a live one, even when the live run alone is over', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: null, maxTotalBytes: 15_000, terminalRetentionMs: null });
    await log.append({ runId: 'old', event: 'agent', data: shot('o', 10_000) });
    await log.append({ runId: 'old', ...END });
    await log.append({ runId: 'live', event: 'agent', data: shot('l1', 10_000) });
    await log.append({ runId: 'live', event: 'agent', data: shot('l2', 10_000) });
    expect((await entries(log, 'old'))[0]!.data).not.toHaveProperty('media');
    expect((await entries(log, 'live')).map(entry => entry.data)).toEqual([shot('l1', 10_000), shot('l2', 10_000)]);
  });

  it('a resumed run is live again and is not slimmed further until it ends again', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 15_000, terminalRetentionMs: null });
    await log.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) });
    await log.append({ runId: 'r', ...END });
    await log.append({ runId: 'r', event: 'agent', data: shot('b', 10_000) });
    await log.append({ runId: 'r', event: 'agent', data: shot('c', 10_000) });
    const live = await entries(log, 'r');
    expect([live[2]!.data, live[3]!.data]).toEqual([shot('b', 10_000), shot('c', 10_000)]);
    await log.append({ runId: 'r', ...END });
    expect((await entries(log, 'r'))[2]!.data).not.toHaveProperty('media');
  });

  it('null budgets keep every byte', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: null, maxTotalBytes: null, terminalRetentionMs: null });
    for (const id of ['a', 'b']) await log.append({ runId: 'r', event: 'agent', data: shot(id, 100_000) });
    await log.append({ runId: 'r', ...END });
    expect((await entries(log, 'r')).slice(0, 2).map(entry => entry.data)).toEqual([shot('a', 100_000), shot('b', 100_000)]);
  });

  it('a dedupe hit returns the slimmed entry the log now holds', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 15_000, terminalRetentionMs: null });
    await log.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) }, { dedupeKey: 'k' });
    await log.append({ runId: 'r', event: 'agent', data: shot('b', 10_000) });
    await log.append({ runId: 'r', ...END });
    const again = await log.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) }, { dedupeKey: 'k' });
    expect(again.data).not.toHaveProperty('media');
    expect(again.id).toBe('1');
  });

  it('frees the budget of entries evicted by maxEntriesPerRun and of dropped runs', async () => {
    const log = createInMemoryEventLog({}, { maxEntriesPerRun: 2, maxBytesPerRun: null, maxTotalBytes: 25_000, terminalRetentionMs: null });
    await log.append({ runId: 'a', event: 'agent', data: shot('a1', 10_000) });
    await log.append({ runId: 'a', event: 'agent', data: shot('a2', 10_000) });
    await log.append({ runId: 'a', event: 'agent', data: shot('a3', 10_000) });
    await log.drop({ runId: 'a' });
    await log.append({ runId: 'old', event: 'agent', data: shot('o', 10_000) });
    await log.append({ runId: 'old', ...END });
    await log.append({ runId: 'b', event: 'agent', data: shot('b1', 10_000) });
    // Held: old (10 KB) + b (10 KB) = within 25 KB, so the ended run keeps its image. Counting the
    // evicted or dropped entries of run `a` would push the total over and slim it.
    expect((await entries(log, 'old'))[0]!.data).toEqual(shot('o', 10_000));
  });

  it('counts a run evicted by maxRuns once, not again when the same append would have slimmed it', async () => {
    const log = createInMemoryEventLog({}, { maxRuns: 2, maxBytesPerRun: 15_000, maxTotalBytes: 20_000, terminalRetentionMs: null });
    await log.append({ runId: 'live1', event: 'agent', data: shot('l1', 10_000) });
    await log.append({ runId: 'live2', event: 'agent', data: shot('l2', 10_000) });
    await log.append({ runId: 'gone', event: 'agent', data: shot('g', 20_000) });
    // Its 'end' makes `gone` the only ended run of three, so the run cap evicts it in the same append
    // that would slim it to its 15 KB budget. Slimming the detached log would take its 20 KB off the
    // total a second time.
    await log.append({ runId: 'gone', ...END });
    expect((await log.replay({ runId: 'gone', afterCursor: null })).kind).not.toBe('ok');
    await log.drop({ runId: 'live2' });
    // Held now: live1 (10 KB). `old` brings it to 22 KB, over the 20 KB whole-log budget, so the
    // ended `old` must lose its image. With the total 20 KB too low, it would look like 2 KB and stay.
    await log.append({ runId: 'old', event: 'agent', data: shot('o', 12_000) });
    await log.append({ runId: 'old', ...END });
    expect((await entries(log, 'old'))[0]!.data).not.toHaveProperty('media');
    expect((await entries(log, 'live1'))[0]!.data).toEqual(shot('l1', 10_000));
  });

  it('reports one cut per budget pass, with original and kept bytes, and only when bytes were cut', async () => {
    const reports: EventLogBudgetReport[] = [];
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 25_000, terminalRetentionMs: null, onBudget: report => reports.push(report) });
    for (const id of ['a', 'b', 'c']) await log.append({ runId: 'r', event: 'agent', data: shot(id, 10_000) });
    expect(reports).toEqual([]);
    await log.append({ runId: 'r', ...END });
    // The cut happens when 'end' is appended, so the run's original size includes that entry. An
    // unbudgeted log with the same entries measures it exactly.
    const unbudgeted = createInMemoryEventLog({}, { terminalRetentionMs: null });
    for (const id of ['a', 'b', 'c']) await unbudgeted.append({ runId: 'r', event: 'agent', data: shot(id, 10_000) });
    await unbudgeted.append({ runId: 'r', ...END });
    const originalBytes = size(await entries(unbudgeted, 'r'));
    const keptBytes = size(await entries(log, 'r'));
    expect(reports).toEqual([{ budget: 'event_log.run', runId: 'r', originalBytes, keptBytes }]);
    expect(keptBytes).toBeLessThan(originalBytes);
  });

  it('reports a whole-log pass without a run id, and contains a throwing reporter', async () => {
    const reports: EventLogBudgetReport[] = [];
    const log = createInMemoryEventLog({}, { maxTotalBytes: 15_000, terminalRetentionMs: null, onBudget: report => reports.push(report) });
    await log.append({ runId: 'old', event: 'agent', data: shot('o', 10_000) });
    await log.append({ runId: 'old', ...END });
    await log.append({ runId: 'live', event: 'agent', data: shot('l', 10_000) });
    expect(reports.map(report => report.budget)).toEqual(['event_log.total']);
    expect(reports[0]!.runId).toBeUndefined();
    expect(reports[0]!.keptBytes).toBeLessThan(reports[0]!.originalBytes);

    const breaking = createInMemoryEventLog({}, { maxBytesPerRun: 15_000, terminalRetentionMs: null,
      onBudget: () => { throw new Error('reporter broke'); } });
    await breaking.append({ runId: 'r', event: 'agent', data: shot('a', 10_000) });
    await breaking.append({ runId: 'r', event: 'agent', data: shot('b', 10_000) });
    await expect(breaking.append({ runId: 'r', ...END })).resolves.toBeDefined();
  });

  it('frees the budget of a compacted ended run', async () => {
    const timers: Array<() => void> = [];
    const scheduler = { schedule: ({ callback }: { callback: () => void }) => { timers.push(callback); return () => {}; } };
    const log = createInMemoryEventLog({}, { maxBytesPerRun: null, maxTotalBytes: 25_000, terminalRetentionMs: 1, scheduler: scheduler as never });
    await log.append({ runId: 'a', event: 'agent', data: shot('a1', 20_000) });
    await log.append({ runId: 'a', ...END });
    timers.forEach(run => run());
    await log.append({ runId: 'b', event: 'agent', data: shot('b1', 20_000) });
    await log.append({ runId: 'b', ...END });
    expect((await entries(log, 'b'))[0]!.data).toEqual(shot('b1', 20_000));
  });
});

describe('slimming never splits a surrogate pair', () => {
  it('cuts one code unit short when the limit falls inside an emoji', async () => {
    const log = createInMemoryEventLog({}, { maxBytesPerRun: 1_000, terminalRetentionMs: null });
    const chunk = `${'e'.repeat(SLIM_TEXT_MAX_CHARS - 1)}\u{1F600}${'e'.repeat(10_000)}`;
    const input = `${'w'.repeat(1023)}\u{1F600}${'w'.repeat(30_000)}`;
    await log.append({ runId: 'r', event: 'stderr', data: { chunk } });
    await log.append({ runId: 'r', event: 'agent', data: { type: 'tool_use', id: 't', name: 'Write', input: { text: input } } });
    await log.append({ runId: 'r', ...END });
    const list = await entries(log, 'r');
    expect(list[0]!.data).toEqual({ chunk: `${'e'.repeat(SLIM_TEXT_MAX_CHARS - 1)}\n[jini: ${CUT}; kept ${SLIM_TEXT_MAX_CHARS - 1} of ${chunk.length} characters]` });
    expect(list[1]!.data).toEqual({ type: 'tool_use', id: 't', name: 'Write', input: { text: `${'w'.repeat(1023)}… [jini: ${CUT}; kept 1023 of ${input.length} characters]` } });
  });
});
