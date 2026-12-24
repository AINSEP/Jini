// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { timingColumns } from '../columns.js';
import { TabRow } from '../tabs.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { scrollLeft?: number }).scrollLeft;
});

it('lets a timing table put away every figure but the name and the slow time', () => {
  const columns = timingColumns({ translate: key => key, locale: 'en' }, { name: 'Route', count: 'Requests' });
  const kept = columns.filter(column => column.dropOrder === undefined).map(column => column.label);

  expect(kept).toEqual(['Route', 'Requests', 'Failed', 'Slow']);
});

it('keeps the selected tab clear of the fade at the end of the row', () => {
  const box = (left: number, right: number) => ({ left, right }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'tablist' ? box(0, 200) : box(150, 200);
  });
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ paddingRight: '24px' } as CSSStyleDeclaration);
  // jsdom lays nothing out, so the scroll position is a plain field here.
  Object.defineProperty(HTMLElement.prototype, 'scrollLeft', { configurable: true, writable: true, value: 0 });
  const items = [{ id: 'a', label: 'First' }, { id: 'b', label: 'Last' }];

  render(<TabRow items={items} selected="b" label="Views" idPrefix="tab" panelId="panel" onSelect={() => {}} />);

  expect(screen.getByRole('tablist').scrollLeft).toBe(24);
});
