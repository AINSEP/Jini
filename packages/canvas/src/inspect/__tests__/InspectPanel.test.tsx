import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CanvasInspection } from '../../contracts.js';
import { InspectPanel } from '../index.js';

const inspection: CanvasInspection = {
  revision: 4,
  screenId: 'screen',
  handle: 'cta',
  declarations: [
    { property: 'color', value: '#ff0000', important: false },
    { property: 'padding', value: '12px', important: true },
  ],
  tokens: [
    { property: 'color', name: '--brand', value: '#0055ff' },
    { property: 'gap', name: '--missing' },
  ],
  probableTokens: [{ property: 'padding', name: '--space', type: 'length', value: '12px' }],
  ancestorPath: ['page', 'card'],
  instance: { screenId: 'screen', handle: 'cta', componentId: 'buy', override: 'Buy now' },
  computed: {
    box: { x: 1, y: 2, width: 30, height: 40 },
    styles: { 'margin-top': '4px', 'padding-left': '8px', 'border-top-width': '1px' },
  },
};

describe('InspectPanel', () => {
  it('shows the box model, CSS, tokens, linked instance and injected colour formats', () => {
    const formatColour = vi.fn(({ value }: { value: string }) =>
      value === '#ff0000' ? [{ label: 'rgb', value: 'rgb(255, 0, 0)' }]
        : value === '#0055ff' ? [{ label: 'oklch', value: 'oklch(0.5 0.2 260)' }]
        : []);
    render(<InspectPanel inspection={inspection} formatColour={formatColour} />);

    const box = screen.getByRole('region', { name: 'Box model' });
    expect(box).toHaveTextContent('30px');
    expect(box).toHaveTextContent('40px');
    expect(box).toHaveTextContent('4px 0 0 0');
    expect(box).toHaveTextContent('0 0 0 8px');
    expect(box).toHaveTextContent('1px 0 0 0');

    const css = screen.getByRole('region', { name: 'Inline CSS' });
    expect(within(css).getByText('padding')).toBeInTheDocument();
    expect(css).toHaveTextContent('!important');

    expect(screen.getByRole('region', { name: 'Token references' })).toHaveTextContent('#0055ff');
    expect(screen.getByRole('region', { name: 'Token references' })).toHaveTextContent('not defined on this board');
    expect(screen.getByRole('region', { name: 'Probable tokens' })).toHaveTextContent('--space');
    expect(screen.getByText('buy')).toBeInTheDocument();
    expect(screen.getByText('Buy now')).toBeInTheDocument();

    const path = screen.getByRole('navigation', { name: 'Ancestor path' });
    expect(within(path).getAllByRole('listitem').map(item => item.textContent)).toEqual(['page', 'card', 'cta']);
    expect(within(path).getAllByRole('listitem')[2]!).toHaveAttribute('aria-current', 'page');

    const colours = screen.getByRole('region', { name: 'Colour formats' });
    expect(colours).toHaveTextContent('rgb(255, 0, 0)');
    expect(colours).toHaveTextContent('oklch(0.5 0.2 260)');
    expect(formatColour).toHaveBeenCalledWith({ value: '12px' });
  });

  it('omits optional sections and translates labels through the host function', () => {
    const withoutComputed = { ...inspection };
    delete withoutComputed.computed;
    delete withoutComputed.instance;
    render(<InspectPanel inspection={withoutComputed} translate={text => `T:${text}`} />);
    expect(screen.queryByRole('region', { name: 'T:Box model' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'T:Colour formats' })).toBeNull();
    expect(screen.getByRole('region', { name: 'T:Inline CSS' })).toBeInTheDocument();
    expect(screen.queryByText(/Linked component/u)).toBeNull();
  });
});
