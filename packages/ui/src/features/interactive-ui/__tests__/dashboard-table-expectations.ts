import { expect } from 'vitest';

/**
 * The dashboard-table contract every renderer shares, read back through getComputedStyle after the
 * renderer injected (or the test mounted) the shared stylesheet. jsdom resolves the cascade but not
 * var() or color-mix(), so colours are checked as the token they reference, never a literal.
 */
export function expectDashboardTable(
  { frame, numericCell, textCell, totalsCell }: {
    frame: Element;
    numericCell?: Element | undefined;
    textCell?: Element | undefined;
    totalsCell?: Element | undefined;
  },
): void {
  const frameStyle = getComputedStyle(frame);
  expect(frame).toHaveClass('jini-ui-data-table-frame');
  // Rounded, bordered container; the frame clips, an inner element scrolls in both axes.
  expect(frameStyle.overflow).toBe('hidden');
  expect(frameStyle.maxWidth).toBe('100%');
  expect(frameStyle.borderRadius).toBe('var(--jini-ui-table-radius, var(--jini-radius-md, 10px))');
  const scroller = frame.querySelector('.jini-ui-data-table-scroll, [data-slot="table-container"]');
  expect(scroller).not.toBeNull();
  const scrollStyle = getComputedStyle(scroller!);
  expect(scrollStyle.overflow).toBe('auto');
  expect(scrollStyle.maxWidth).toBe('100%');
  expect(scrollStyle.maxHeight).toBe('var(--jini-ui-table-max-height, 32rem)');
  expect(scroller!.querySelector('table')).toHaveClass('jini-ui-data-table');

  // Header: sticky inside the scroller, muted 12px/600 on the tinted surface token.
  const headers = [...frame.querySelectorAll('thead th')];
  expect(headers.length).toBeGreaterThan(0);
  for (const header of headers) {
    const style = getComputedStyle(header);
    expect(style.position).toBe('sticky');
    expect(style.top).toBe('0px');
    expect(style.getPropertyValue('background')).toBe('var(--jini-ui-table-c-header)');
    expect(style.color).toBe('var(--jini-ui-table-c-muted)');
    expect(style.fontSize).toBe('0.75rem');
    expect(style.fontWeight).toBe('600');
  }

  // Body rows: 10px 12px padding, hairline divider token.
  const bodyCell = frame.querySelector('tbody td');
  expect(bodyCell).not.toBeNull();
  const bodyStyle = getComputedStyle(bodyCell!);
  expect(bodyStyle.paddingTop).toBe('10px');
  expect(bodyStyle.paddingLeft).toBe('12px');
  expect(bodyStyle.getPropertyValue('border-bottom')).toBe('1px solid var(--jini-ui-table-c-divider)');

  if (numericCell) {
    expect(numericCell).toHaveAttribute('data-numeric', 'true');
    const style = getComputedStyle(numericCell);
    expect(style.textAlign).toBe('right');
    expect(style.getPropertyValue('font-variant-numeric')).toBe('tabular-nums');
  }
  if (textCell) {
    const text = textCell.querySelector('.jini-ui-data-table-cell-text');
    expect(text).not.toBeNull();
    const style = getComputedStyle(text!);
    expect(style.overflow).toBe('hidden');
    expect(style.textOverflow).toBe('ellipsis');
    expect(style.whiteSpace).toBe('nowrap');
    expect(textCell.getAttribute('title')).toBe(text!.textContent);
  }
  if (totalsCell) {
    expect(totalsCell.closest('tr')).toHaveClass('jini-ui-data-table-totals');
    expect(totalsCell.closest('tfoot')).not.toBeNull();
    const style = getComputedStyle(totalsCell);
    expect(style.fontWeight).toBe('600');
    expect(style.position).toBe('sticky');
    expect(style.bottom).toBe('0px');
  }
}
