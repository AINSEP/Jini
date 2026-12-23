import { describe, expect, it } from 'vitest';
import { nextStickToBottom } from '../MessageList.rules.js';

describe('nextStickToBottom', () => {
  const box = (scrollTop: number, scrollHeight = 500) => ({ scrollTop, scrollHeight, clientHeight: 100 });

  it('re-sticks whenever the transcript is at the bottom, even if it was unstuck', () => {
    expect(nextStickToBottom(box(400), { wasSticking: false, previousScrollTop: 0 })).toBe(true);
  });

  it('unsticks when the position moved up', () => {
    expect(nextStickToBottom(box(150), { wasSticking: true, previousScrollTop: 200 })).toBe(false);
  });

  it('keeps sticking when the position did not move but the content grew past it', () => {
    expect(nextStickToBottom(box(200), { wasSticking: true, previousScrollTop: 200 })).toBe(true);
  });

  it('unsticks on a small move up that is still within the bottom slack, and resumes on return', () => {
    expect(nextStickToBottom(box(397), { wasSticking: true, previousScrollTop: 400 })).toBe(false);
    expect(nextStickToBottom(box(400), { wasSticking: false, previousScrollTop: 397 })).toBe(true);
  });

  it('keeps sticking when a taller box clamps the position onto the new bottom', () => {
    const taller = { scrollTop: 380, scrollHeight: 500, clientHeight: 120 };
    expect(nextStickToBottom(taller, { wasSticking: true, previousScrollTop: 400 })).toBe(true);
  });

  it('stays unstuck when the user scrolls down but not all the way', () => {
    expect(nextStickToBottom(box(300), { wasSticking: false, previousScrollTop: 100 })).toBe(false);
  });
});

it('keeps following after a row shrinks but stops for upward movement beyond that shrink', () => {
  const previous = { wasSticking: true, previousScrollTop: 300, previousScrollHeight: 900 };
  expect(nextStickToBottom({ scrollTop: 200, scrollHeight: 800, clientHeight: 300 }, previous)).toBe(true);
  expect(nextStickToBottom({ scrollTop: 180, scrollHeight: 800, clientHeight: 300 }, previous)).toBe(false);
});
