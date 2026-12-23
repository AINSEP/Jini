import { describe, expect, it } from 'vitest';
import type { RunLifecycle } from '../../run-lifecycle.js';
import type { RunByteJournal } from '../../continuation/journal.js';
import { createRawChannelListener, createRunEventQueue, STDERR_LOG_MAX_BYTES, STDERR_LOG_TAIL_CHARS } from '../event-io.js';

/** A listener wired to a recording lifecycle and journal on a real run event queue. */
function harness(channel: 'stdout' | 'stderr') {
  const emitted: string[] = [];
  const journaled: string[] = [];
  const lifecycle = { emit: async ({ input }: { input: { data: { chunk: string } } }) => { emitted.push(input.data.chunk); } } as unknown as RunLifecycle;
  const journal = { record: async ({ entry }: { entry: { content: string } }) => { journaled.push(entry.content); } } as unknown as RunByteJournal;
  const queue = createRunEventQueue({});
  const listener = createRawChannelListener({ runId: 'r', lifecycle, journal, enqueueEmit: queue.enqueueEmit, channel });
  return { listener, emitted, journaled, settled: () => queue.getTail() };
}

describe('createRawChannelListener — stderr head and tail', () => {
  it('passes stderr through unchanged up to the limit', async () => {
    const h = harness('stderr');
    h.listener('warning: low disk space\n');
    h.listener.flush();
    await h.settled();
    expect(h.emitted).toEqual(['warning: low disk space\n']);
  });

  it('past the limit: one notice, then the last 16 KiB at close with the count left out; the journal keeps every byte', async () => {
    const h = harness('stderr');
    const head = 'h'.repeat(STDERR_LOG_MAX_BYTES);
    h.listener(head);
    h.listener('x'.repeat(40_000));
    h.listener('y '.repeat(20_000));
    h.listener('the real reason it died\n');
    await h.settled();
    expect(h.emitted).toEqual([head, `\n[jini] agent stderr passed the ${STDERR_LOG_MAX_BYTES}-byte run log limit; later stderr is left out except its last ${STDERR_LOG_TAIL_CHARS} characters, kept when the process exits.\n`]);
    h.listener.flush();
    await h.settled();
    const tail = ('y '.repeat(20_000) + 'the real reason it died\n').slice(-STDERR_LOG_TAIL_CHARS);
    expect(h.emitted[2]).toBe(`\n[jini] 80024 bytes of agent stderr were left out of the run log; the last ${STDERR_LOG_TAIL_CHARS} characters follow.\n${tail}`);
    expect(h.journaled.join('').length).toBe(STDERR_LOG_MAX_BYTES + 80_024);
    // A second flush has nothing left to release.
    h.listener.flush();
    await h.settled();
    expect(h.emitted).toHaveLength(3);
  });

  it('does not split a word between the head and what is left out', async () => {
    const h = harness('stderr');
    const head = 'w '.repeat((STDERR_LOG_MAX_BYTES - 10) / 2);
    h.listener(head);
    h.listener('made-up-');
    h.listener('value rest\n');
    h.listener.flush();
    await h.settled();
    expect(h.emitted[0]).toBe(head);
    expect(h.emitted[1]).toContain('passed the');
    expect(h.emitted[2]).toContain('follow.\nmade-up-value rest\n');
  });

  it('still ends the head between words when one large read crosses the limit', async () => {
    const h = harness('stderr');
    const head = 'w '.repeat((STDERR_LOG_MAX_BYTES - 40_000) / 2);
    h.listener(`${head}made-up-`);
    h.listener(`value ${'w '.repeat(30_000)}`);
    await h.settled();
    expect(h.emitted[0]).toBe(head);
  });

  it('releases a word still held near the limit when the child closes under it', async () => {
    const h = harness('stderr');
    const head = 'w '.repeat((STDERR_LOG_MAX_BYTES - 100) / 2);
    h.listener(`${head}last`);
    h.listener.flush();
    await h.settled();
    expect(h.emitted).toEqual([head, 'last']);
  });

  it('counts bytes, not characters', async () => {
    const h = harness('stderr');
    h.listener('é'.repeat(STDERR_LOG_MAX_BYTES / 2));
    h.listener('é');
    await h.settled();
    expect(h.emitted).toHaveLength(2);
    expect(h.emitted[1]).toContain('passed the');
  });
});

describe('createRawChannelListener — stdout lines', () => {
  it('rejoins a JSON-RPC line split across reads, summarizes its image, and releases the final unterminated line on flush', async () => {
    const h = harness('stdout');
    const line = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { content: [{ type: 'image', mimeType: 'image/png', data: 'P'.repeat(200_000) }] } });
    for (let at = 0; at < line.length; at += 65_536) h.listener(line.slice(at, at + 65_536));
    h.listener('\n{"tail":true}');
    await h.settled();
    expect(h.emitted).toEqual([`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { content: [{ type: 'image', mimeType: 'image/png', data: '[image image/png; 200000 base64 characters]' }] } })}\n`]);
    h.listener.flush();
    await h.settled();
    expect(h.emitted[1]).toBe('{"tail":true}');
    expect(h.journaled.join('')).toBe(`${line}\n{"tail":true}`);
  });
});

describe('createRawChannelListener — UTF-8 split across reads', () => {
  it('keeps a multi-byte character whose bytes arrive in two reads', async () => {
    const h = harness('stderr');
    const bytes = Buffer.from('café €\n', 'utf8');
    // Split inside the 3-byte euro sign: toString on each half would give two U+FFFD.
    const cut = bytes.indexOf(0xe2) + 1;
    h.listener(bytes.subarray(0, cut));
    h.listener(bytes.subarray(cut));
    h.listener.flush();
    await h.settled();
    expect(h.emitted.join('')).toBe('café €\n');
    expect(h.journaled.join('')).toBe('café €\n');
  });

  it('releases a character left incomplete at close as one U+FFFD rather than dropping it', async () => {
    const h = harness('stderr');
    h.listener(Buffer.from([0x6f, 0x6b, 0xe2, 0x82]));
    h.listener.flush();
    await h.settled();
    expect(h.emitted.join('')).toBe('ok�');
  });

  it('keeps the stderr tail from starting inside a surrogate pair', async () => {
    const h = harness('stderr');
    h.listener('h'.repeat(STDERR_LOG_MAX_BYTES));
    // The emoji is 4 UTF-8 bytes and 2 UTF-16 code units; the tail window starts on its second unit,
    // so the kept tail must start after it instead.
    h.listener(`\u{1F600} ${'t'.repeat(STDERR_LOG_TAIL_CHARS - 2)}`);
    h.listener.flush();
    await h.settled();
    expect(h.emitted[2]).toBe(`\n[jini] ${5 + STDERR_LOG_TAIL_CHARS - 2} bytes of agent stderr were left out of the run log; the last ${STDERR_LOG_TAIL_CHARS - 2} characters follow.\n${'t'.repeat(STDERR_LOG_TAIL_CHARS - 2)}`);
  });
});
