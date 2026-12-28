// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { renderBanner, type ConsentPlacement } from '../render/banner.js';

/** Where the cascade puts the banner and its corner reopen button for one host placement. */
function corners(placement?: ConsentPlacement) {
  const rendered = renderBanner(
    { mode: 'jini', client: { contract: 1, policy: '2026-10-26', regionMode: 'auto' }, copy: {} },
    placement === undefined ? {} : { placement },
  );
  document.head.innerHTML = rendered.head;
  document.body.innerHTML = rendered.body;
  const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
  const pill = style('.jini-consent-reopen');
  return { pill: { left: pill.left, right: pill.right, top: pill.top, bottom: pill.bottom } };
}

describe('the reopen button sits where the banner opened', () => {
  test.each([
    ['bottom-right', { left: '', right: '1rem', top: '', bottom: '1rem' }],
    ['bottom-left', { left: '1rem', right: 'auto', top: '', bottom: '1rem' }],
    ['top-bar', { left: '', right: '1rem', top: '1rem', bottom: 'auto' }],
    ['bottom-bar', { left: '', right: '1rem', top: '', bottom: '1rem' }],
  ] as const)('%s', (placement, pill) => {
    expect(corners(placement).pill).toEqual(pill);
  });

  test('a host that sets no placement gets the right corner', () => {
    expect(corners().pill).toEqual({ left: '', right: '1rem', top: '', bottom: '1rem' });
  });
});
