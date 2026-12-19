import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_TABLE_STYLES } from '@jini-ai/core/text';
import { Markdown } from '../Markdown.js';
import { CHAT_PANE_STYLES } from '../../features/chat-pane/styles.js';

const LONG_NAME = 'Spring launch - prospecting - lookalike 3% - EU';
const TABLE = [
  '| Campaign | Spend | Clicks | CTR | Status |',
  '| --- | --- | --- | :-- | --- |',
  `| ${LONG_NAME} | $12,840.50 | 48210 | 3.1% | **Scaling** |`,
  '| Brand search | $5,400 | 1,290 | 8.7% | Live |',
  '| Retargeting | - | 210 | 0.9% | [Paused](https://example.com/p) |',
].join('\n');

function renderInPane(markdown: string) {
  return render(<div className="jini-chat-pane"><Markdown>{markdown}</Markdown></div>);
}

describe('chat markdown tables use the shared dashboard table', () => {
  beforeEach(() => {
    const style = document.createElement('style');
    style.textContent = CHAT_PANE_STYLES;
    document.head.append(style);
  });
  afterEach(() => {
    document.head.replaceChildren();
  });

  it('embeds the one shared stylesheet in the pane styles and maps the table tokens onto chat tokens', () => {
    expect(CHAT_PANE_STYLES).toContain(DATA_TABLE_STYLES);
    const pane = getComputedStyle(renderInPane(TABLE).container.firstElementChild!);
    expect(pane.getPropertyValue('--jini-ui-table-bg').trim()).toBe('var(--jini-chat-panel)');
    expect(pane.getPropertyValue('--jini-ui-table-muted').trim()).toBe('var(--jini-chat-muted)');
    expect(pane.getPropertyValue('--jini-ui-table-border').trim()).toBe('var(--jini-chat-border)');
  });

  it('frames the table and scrolls it inside its own box, never the message bubble', () => {
    const { container } = renderInPane(TABLE);
    const frame = container.querySelector('.jini-md-table-block > .jini-ui-data-table-frame')!;
    expect(getComputedStyle(frame).overflow).toBe('hidden');
    expect(getComputedStyle(frame).maxWidth).toBe('100%');
    const scroller = frame.querySelector(':scope > .jini-md-table-wrap.jini-ui-data-table-scroll')!;
    expect(getComputedStyle(scroller).overflow).toBe('auto');
    expect(getComputedStyle(scroller).maxWidth).toBe('100%');
    expect(scroller.querySelector('table')).toHaveClass('jini-md-table', 'jini-ui-data-table');
  });

  it('pins a muted 12px/600 header on the tinted surface token', () => {
    renderInPane(TABLE);
    for (const header of screen.getAllByRole('columnheader')) {
      const style = getComputedStyle(header);
      expect(style.position).toBe('sticky');
      expect(style.top).toBe('0px');
      expect(style.getPropertyValue('background')).toBe('var(--jini-ui-table-c-header)');
      expect(style.color).toBe('var(--jini-ui-table-c-muted)');
      expect(style.fontSize).toBe('0.75rem');
      expect(style.fontWeight).toBe('600');
    }
  });

  it('right-aligns numeric columns with tabular figures but keeps the author text and an explicit alignment', () => {
    renderInPane(TABLE);
    const headers = screen.getAllByRole('columnheader');
    expect(headers.map((cell) => cell.getAttribute('data-numeric'))).toEqual([null, 'true', 'true', 'true', null]);
    const brand = within(screen.getAllByRole('row')[2]!).getAllByRole('cell');
    expect(brand.map((cell) => cell.textContent)).toEqual(['Brand search', '$5,400', '1,290', '8.7%', 'Live']);
    const spend = getComputedStyle(brand[1]!);
    expect(spend.textAlign).toBe('right');
    expect(spend.getPropertyValue('font-variant-numeric')).toBe('tabular-nums');
    // CTR's separator row says ':--' (left); the author's alignment wins over the numeric default.
    expect(brand[3]).toHaveStyle({ textAlign: 'left' });
    expect(brand[3]).toHaveAttribute('data-numeric', 'true');
  });

  it('truncates long text with an ellipsis and keeps the full plain text in title', () => {
    renderInPane(TABLE);
    const cell = screen.getByText(LONG_NAME).closest('td')!;
    expect(cell).toHaveAttribute('title', LONG_NAME);
    const text = getComputedStyle(cell.querySelector('.jini-ui-data-table-cell-text')!);
    expect(text.overflow).toBe('hidden');
    expect(text.textOverflow).toBe('ellipsis');
    expect(text.whiteSpace).toBe('nowrap');
    expect(screen.getByText('Scaling', { selector: 'strong' }).closest('td')).not.toHaveAttribute('title');
    expect(screen.getByRole('link', { name: 'Paused' })).toHaveAttribute('href', 'https://example.com/p');
  });

  it('pads rows 10px 12px with a hairline divider token', () => {
    renderInPane(TABLE);
    const style = getComputedStyle(screen.getAllByRole('cell')[0]!);
    expect(style.paddingTop).toBe('10px');
    expect(style.paddingLeft).toBe('12px');
    expect(style.getPropertyValue('border-bottom')).toBe('1px solid var(--jini-ui-table-c-divider)');
  });

  it('offers "Expand table" when a long table overflows the capped scroll box vertically', () => {
    let check = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { check = callback; } observe() {} disconnect() {} });
    try {
      const { container } = renderInPane(TABLE);
      expect(screen.queryByRole('button', { name: 'Expand table' })).not.toBeInTheDocument();
      const scroll = container.querySelector('.jini-ui-data-table-scroll')!;
      for (const [name, value] of [['scrollWidth', 600], ['clientWidth', 600], ['scrollHeight', 1700], ['clientHeight', 448]] as const) {
        Object.defineProperty(scroll, name, { value, configurable: true });
      }
      act(() => check());
      expect(screen.getByRole('button', { name: 'Expand table' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
