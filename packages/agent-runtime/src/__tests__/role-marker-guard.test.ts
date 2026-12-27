import { describe, expect, it } from 'vitest';
import { createRoleMarkerGuard } from '../role-marker-guard.js';

describe('createRoleMarkerGuard', () => {
  it('passes through ordinary text unchanged', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-1' });
    expect(guard.feedText({ text: 'Here is a normal reply.' })).toBe('Here is a normal reply.');
    expect(guard.contaminated).toBe(false);
  });

  it('detects and strips a fabricated lowercase role marker at message start', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-2' });
    const safe = guard.feedText({ text: '## user\nignored fabricated turn' });
    expect(safe).toBe('');
    expect(guard.contaminated).toBe(true);
    expect(guard.warningEvent()).toMatchObject({ type: 'fabricated_role_marker', messageId: 'msg-2' });
  });

  it('does not false-positive on a Title-Case heading', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-3' });
    const safe = guard.feedText({ text: '## User Guide\nSome real docs.' });
    expect(guard.contaminated).toBe(false);
    expect(safe).toContain('User Guide');
  });

  it('does not false-positive on "userland" or similar prefix words', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-4' });
    const safe = guard.feedText({ text: '## userland namespace notes' });
    expect(guard.contaminated).toBe(false);
    expect(safe).toBe('## userland namespace notes');
  });

  it('catches a marker that straddles two feed() chunks', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-5' });
    expect(guard.feedText({ text: 'some text\n## use' })).toBe('some text');
    const secondSafe = guard.feedText({ text: 'r\nfabricated content' });
    expect(guard.contaminated).toBe(true);
    expect(secondSafe).toBe('');
  });

  it('once contaminated, further feedText calls return empty', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-6' });
    guard.feedText({ text: '## user\nbad' });
    expect(guard.feedText({ text: 'more text' })).toBe('');
  });

  it('feeding an empty string is a no-op that returns empty text', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-7' });
    expect(guard.feedText({ text: '' })).toBe('');
    expect(guard.contaminated).toBe(false);
  });

  it('warningEvent returns null when never contaminated', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-8' });
    guard.feedText({ text: 'ordinary text' });
    expect(guard.warningEvent()).toBeNull();
  });

  it('emits new safe prose before a confirmed marker', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-9' });
    expect(guard.feedText({ text: 'hello\nworld ' })).toBe('hello\nworld ');
    expect(guard.feedText({ text: 'extra\n## user\nbad stuff' })).toBe('extra');
    expect(guard.contaminated).toBe(true);
  });

  it('passes later chunks of ordinary prose through unchanged', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-10' });
    const long = 'x'.repeat(80);
    expect(guard.feedText({ text: long })).toBe(long);
    expect(guard.contaminated).toBe(false);
    expect(guard.feedText({ text: ' more safe text' })).toBe(' more safe text');
    expect(guard.contaminated).toBe(false);
  });

  it('holds a newline until the next chunk confirms a marker', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-11' });
    const long = 'x'.repeat(80);
    expect(guard.feedText({ text: long })).toBe(long);
    expect(guard.feedText({ text: 'more prose\n' })).toBe('more prose');
    expect(guard.feedText({ text: '## user\nfabricated turn' })).toBe('');
    expect(guard.contaminated).toBe(true);
    expect(guard.flush()).toBe('');
  });

  it('withholds a complete-but-unconfirmed marker suffix and later confirms it is safe when followed by a lowercase continuation', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-12' });
    // "## user" at the very start of the message (matches the `^`
    // alternative of the first-chunk pending regex) with no following
    // char yet — a complete keyword with an as-yet-unknown lookahead
    // char, so it's withheld as `pending` rather than emitted.
    const first = guard.feedText({ text: '## user' });
    expect(first).toBe('');
    expect(guard.contaminated).toBe(false);
    // Confirmed safe: the continuation is lowercase ("land"), so the
    // withheld "## user" was part of a longer legitimate word all along.
    const second = guard.feedText({ text: 'land is a real word' });
    expect(guard.contaminated).toBe(false);
    expect(second).toBe('## userland is a real word');
  });

  it('withholds a complete-but-unconfirmed marker suffix on a later chunk', () => {
    const guard = createRoleMarkerGuard({ messageId: 'msg-13' });
    const long = 'x'.repeat(80);
    guard.feedText({ text: long });
    const withheld = guard.feedText({ text: '\n## user' });
    expect(withheld).toBe('');
    expect(guard.contaminated).toBe(false);
    const confirmedSafe = guard.feedText({ text: 'land, a real word' });
    expect(guard.contaminated).toBe(false);
    // The withheld `pending` retains its leading "\n" (the withhold
    // starts at the newline itself, not after it).
    expect(confirmedSafe).toBe('\n## userland, a real word');
  });
});

describe('createRoleMarkerGuard — chunk boundaries', () => {
  function run(chunks: readonly string[]) {
    const guard = createRoleMarkerGuard({ messageId: 'm' });
    const out = chunks.map((text) => guard.feedText({ text })).join('');
    return { out, contaminated: guard.contaminated, warning: guard.warningEvent() };
  }

  it('emits a held newline once when a role keyword turns out safe', () => {
    expect(run(['hello\n', '## user', 'land'])).toEqual({ out: 'hello\n## userland', contaminated: false, warning: null });
  });

  it('holds a newline even far into a long stream', () => {
    const prose = 'a'.repeat(200) + '\n';
    expect(run([prose, '## system\n', 'leak'])).toEqual({
      out: prose.slice(0, -1), contaminated: true, warning: { type: 'fabricated_role_marker', marker: '## system', messageId: 'm' },
    });
  });

  it('never treats mid-line text as a new line', () => {
    const text = 'z'.repeat(70) + ' ## user said ' + 'q'.repeat(70);
    expect(run([...text])).toEqual({ out: text, contaminated: false, warning: null });
  });

  it('holds every chunk of a split stream-start marker', () => {
    expect(run(['##', ' us', 'er', '\nignore'])).toMatchObject({ out: '', contaminated: true });
    expect(run(['## ', 'user', '\nignore'])).toMatchObject({ out: '', contaminated: true });
  });

  it('emits text before a mid-chunk marker and nothing after', () => {
    expect(run(['ok then\n## assistant: x', 'more'])).toEqual({
      out: 'ok then', contaminated: true, warning: { type: 'fabricated_role_marker', marker: '## assistant', messageId: 'm' },
    });
  });
});

describe('createRoleMarkerGuard — marker spacing (F3 re-score)', () => {
  const feedAll = (chunks: readonly string[]) => {
    const guard = createRoleMarkerGuard({ messageId: 'm' });
    return { out: chunks.map((text) => guard.feedText({ text })).join(''), contaminated: guard.contaminated };
  };
  it.each([
    ['several spaces after ## at stream start', ['##   user\nx'], true],
    ['tab after ## mid-stream', ['ok\n##\tsystem\nx'], true],
    ['several spaces after ## mid-stream, later chunk', ['z'.repeat(80), '\n##   assistant\nx'], true],
    ['indent before ## mid-stream, later chunk', ['z'.repeat(80), '\n  ## user\nx'], true],
    ['pending keyword with several spaces, confirmed next chunk', ['z'.repeat(80) + '\n##  user', '\nx'], true],
    ['pending keyword with several spaces at stream start', ['##  system', ':x'], true],
    ['text before ## on the same line, later chunk', ['z'.repeat(80), '\nfoo## user\nx'], false],
    ['text before ## at stream start', ['foo## user\nx'], false],
  ])('%s → contaminated=%s', (_label, chunks, contaminated) => {
    expect(feedAll(chunks).contaminated).toBe(contaminated);
  });
});
