import { describe, expect, it } from 'vitest';
import { describeToolCallDetail } from '../tool-call-detail.js';
import { persistedToolInput } from '../persisted-events.js';

describe('a tool payload a person can read', () => {
  it('shows line breaks and quotes as written', () => {
    const detail = describeToolCallDetail({ input: { title: 'Hi', html: '<p class="a">one</p>\n<p>two</p>' } });
    expect(detail.inputText).toBe('title: Hi\nhtml:\n  <p class="a">one</p>\n  <p>two</p>');
  });

  it('unpacks JSON held inside a string in a result', () => {
    const content = JSON.stringify({ rows: [{ meta: JSON.stringify({ state: 'draft' }) }] });
    const detail = describeToolCallDetail({ input: null, result: { content } });
    expect(detail.outputText).toBe('rows:\n  -\n    meta:\n      state: draft');
  });

  it('says a stored input was shortened instead of printing the storage marker', () => {
    const detail = describeToolCallDetail({ input: persistedToolInput({ body: 'x'.repeat(70_000) }) }, { maxChars: Infinity });
    expect(detail.inputText).toBe(`body: ${'x'.repeat(4096)}… (shortened: the first 4096 of 70000 characters were kept)`);
  });

  it('shows the start of an input too large to keep, not its storage record', () => {
    const input = persistedToolInput(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'line\n'.repeat(900)])));
    const text = describeToolCallDetail({ input }, { maxChars: Infinity }).inputText!;
    expect(text).toMatch(/^Too large to keep in full \(\d+ characters\)\. It begins:\n\{"k0":"line\nline\n/);
    expect(text).not.toContain('__jini_truncated__');
  });

  it('still hides a secret', () => {
    const key = 'sk-abcdefghijklmnopqrstuvwxyz012345';
    const detail = describeToolCallDetail({ input: { note: `use\n${key}`, apiKey: key } });
    expect(detail.inputText).not.toContain(key);
  });

  it('leaves JSON that already reads, and the copied diagnostic, as they were', () => {
    expect(describeToolCallDetail({ input: { element: 'a' } }).inputText).toBe('{\n  "element": "a"\n}');
    const copied = describeToolCallDetail({ input: undefined, result: { content: '{"a":"x\\ny"}', isError: true } }, { resultPresentation: 'copy-diagnostic' });
    expect(copied.outputText).toBe('{\n  "a": "x\\ny"\n}');
  });

  it('does not show the internal call id of a shortened echo', () => {
    const detail = describeToolCallDetail({ input: null, result: { content: 'Result shown by delegated call toolu_1.' } });
    expect(detail.outputText).toBe('This result is shown with the step that ran it.');
  });
});
