import { describe, expect, it } from 'vitest';
import { redactUserText } from '../user-text-redaction.js';

const opaque = 'aZ9kQ2mX7pL4vB8nR1tY6wC3hJ5dF0gS2eU7iO4q';
const campaign = `campaign_${opaque}`;
const lead = `lead_${opaque}`;

describe('opt-in opaque token redaction', () => {
  it('preserves full exact and regex IDs but masks other wrapped and single-word tokens', () => {
    const text = `Use (${campaign}) and \`${lead}\`, not "${opaque}".\r\n  ${opaque}\r\nDone`;
    expect(redactUserText({ text }, { safeIds: [campaign, /^lead_[A-Za-z0-9]+$/g] })).toEqual({
      text: `Use (${campaign}) and \`${lead}\`, not "[token removed]".\r\n  [token removed]\r\nDone`,
      secretRedacted: true,
      count: 2,
    });
  });

  it('leaves default behavior unchanged and permits opting in without IDs', () => {
    const text = `[${opaque}]\n${opaque}`;
    expect(redactUserText({ text })).toEqual({ text, secretRedacted: false, count: 0 });
    expect(redactUserText({ text }, { safeIds: [] })).toEqual({
      text: '[[token removed]]\n[token removed]', secretRedacted: true, count: 2,
    });
  });

  it('requires whole-candidate matches and does not mutate a caller regex', () => {
    const pattern = /lead_[A-Za-z0-9]+/g;
    pattern.lastIndex = 4;
    const text = `${lead}\n${lead}\nnot_${lead}`;
    expect(redactUserText({ text }, { safeIds: [pattern, lead.toUpperCase()] })).toEqual({
      text: `${lead}\n${lead}\n[token removed]`, secretRedacted: true, count: 1,
    });
    expect(pattern.lastIndex).toBe(4);
  });

  it('does not let allowlisted IDs override credential rules or secret fields', () => {
    const knownKey = 'sk-' + opaque;
    const text = `password=${campaign}\n${knownKey}`;
    expect(redactUserText({ text }, { safeIds: [/.+/] })).toEqual({
      text: 'password=[token removed]\n[token removed]', secretRedacted: true, count: 2,
    });
    expect(redactUserText({ text: campaign }, { safeIds: [campaign], secretField: true })).toEqual({
      text: '[token removed]', secretRedacted: true, count: 1,
    });
  });

  it('keeps ordinary paths, URLs, hex and inline prose and is idempotent', () => {
    const ordinary = `Open ${opaque} at "https://example.test/a/${opaque}" or "/tmp/${opaque}".\n${'0123456789abcdef'.repeat(3)}`;
    const options = { safeIds: [] };
    const first = redactUserText({ text: `${ordinary}\n${opaque}` }, options);
    expect(first).toEqual({ text: `${ordinary}\n[token removed]`, secretRedacted: true, count: 1 });
    expect(redactUserText({ text: first.text }, options)).toEqual({
      text: first.text, secretRedacted: false, count: 0,
    });
  });
});
