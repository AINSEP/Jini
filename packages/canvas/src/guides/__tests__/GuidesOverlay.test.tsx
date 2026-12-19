import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { gridaSnapPort } from '../../adapters/grida-snap/index.js';
import { gridAnchorEdges, snapDrag } from '../../board/snap-drag.js';
import { GuidesOverlay, SmartGuides, gridStyle, validOverlaySize } from '../GuidesOverlay.js';
import type { CanvasSnapPort } from '../ports.js';

const screenWithGuides = {
  grids: [{ id: 'columns', kind: 'columns' as const, count: 4, gutter: 16, margin: 24, color: '#2563eb80' }],
  guides: [
    { id: 'left', axis: 'x' as const, position: 100 },
    { id: 'right', axis: 'x' as const, position: 220 },
    { id: 'top', axis: 'y' as const, position: 60 },
  ],
};

describe('GuidesOverlay', () => {
  it('aligns a selection to a scaled ruler guide and row and projects the matches through pan and zoom', () => {
    const target = {
      id: 'frame', x: 100, y: 50, width: 400, height: 300, kind: 'screen' as const,
    };
    const drawing = { id: 'ink', type: 'ellipse', x: 148, y: 240, version: 2 };
    const input = {
      snap: gridaSnapPort, viewport: { x: -10, y: 5, zoom: 2 }, selectedIds: ['card', 'ink'],
      scene: [
        target,
        { id: 'card', kind: 'note' as const, x: 148, y: 212, width: 20, height: 20 },
        { ...drawing, drawing, kind: 'drawing' as const, width: 10, height: 10 },
      ],
      screens: [{
        ...target, html: '', viewportWidth: 800,
        guides: [{ id: 'vertical', axis: 'x' as const, position: 100 }],
        grids: [{ id: 'rows', kind: 'rows' as const, margin: 30, gutter: 20, count: 2, offset: 10 }],
      }],
    };
    const drag = snapDrag(input);
    expect(drag.scene[0]).toBe(target);
    expect(drag.scene[1]).toMatchObject({ x: 150, y: 210 });
    expect(drag.scene[2]).toMatchObject({ x: 150, y: 238, drawing: { ...drawing, x: 150, y: 238 } });
    const { rerender } = render(<SmartGuides guides={drag.guides} />);
    expect(screen.getAllByTestId('guide-line').map(line => [line.style.left, line.style.top])).toEqual([
      ['280px', '0px'], ['0px', '430px'],
    ]);
    const miss = snapDrag({ ...input, viewport: { ...input.viewport, zoom: 3 } });
    expect(miss.scene).toBe(input.scene);
    rerender(<SmartGuides guides={miss.guides} />);
    expect(screen.queryByTestId('smart-guides')).toBeNull();
    expect(snapDrag({ ...input, selectedIds: [] }).scene).toBe(input.scene);
    expect(snapDrag({ ...input, selectedIds: ['frame', 'card', 'ink'] }).guides).toEqual([]);
  });

  it('paints the column grid with CSS gradients and draws guides and rulers', () => {
    render(<GuidesOverlay screen={screenWithGuides} width={800} height={600} />);
    const grid = screen.getByTestId('guide-grid');
    expect(grid).toHaveAttribute('data-grid-kind', 'columns');
    expect(grid.style.backgroundImage).toContain('repeating-linear-gradient');
    expect(grid.style.backgroundImage).toContain('transparent');
    expect(grid.style.backgroundImage).toContain('192px');
    expect(grid.style.backgroundSize).toBe('752px 100%');
    expect(screen.getAllByTestId('guide-line').map(line => line.getAttribute('data-guide-axis'))).toEqual(['x', 'x', 'y']);
    expect(screen.getByTestId('guide-ruler-x')).toHaveTextContent('100');
    expect(screen.getByTestId('guide-ruler-y')).toHaveTextContent('600');
  });

  it('combines column and row gradients and skips hidden or impossible tracks', () => {
    const combined = gridStyle({ id: 'all', kind: 'grid', count: 2, gutter: 10, margin: 10, offset: 5 }, { width: 210, height: 110 });
    expect(combined?.backgroundImage?.match(/repeating-linear-gradient/gu)).toHaveLength(2);
    expect(combined?.backgroundSize).toBe('190px 100%, 100% 90px');
    expect(combined?.backgroundPosition).toBe('15px 0, 0 15px');
    expect(gridStyle({ id: 'rows', kind: 'rows', count: 2, gutter: 10, margin: 10 }, { width: 210, height: 110 })?.backgroundImage).toContain('to bottom');
    expect(gridStyle({ id: 'columns', kind: 'columns', count: 2, gutter: 10, margin: 10 }, { width: 210, height: 110 })?.backgroundImage).toContain('to right');
    expect(gridStyle({ id: 'empty-columns', kind: 'columns', count: 4, gutter: 30, margin: 0 }, { width: 60, height: 60 })).toBeUndefined();
    expect(gridStyle({ id: 'empty-rows', kind: 'rows', count: 4, gutter: 30, margin: 0 }, { width: 60, height: 60 })).toBeUndefined();
    expect(gridStyle({ id: 'no-width', kind: 'columns', count: 2, gutter: 10, margin: 10 }, { width: 0, height: 100 })).toBeUndefined();
    expect(gridStyle({ id: 'no-height', kind: 'rows', count: 2, gutter: 10, margin: 10 }, { width: 100, height: 0 })).toBeUndefined();
    expect(gridStyle({ id: 'hidden', kind: 'grid', count: 2, gutter: 10, margin: 10, visible: false }, { width: 210, height: 110 })).toBeUndefined();
  });

  it('renders nothing without grids, guides, measurements or a usable size', () => {
    const { container, rerender } = render(<GuidesOverlay screen={{}} width={100} height={100} />);
    expect(container.firstChild).toBeNull();
    rerender(<GuidesOverlay screen={{ guides: screenWithGuides.guides }} width={Number.NaN} height={100} />);
    expect(container.firstChild).toBeNull();
    rerender(<GuidesOverlay screen={{ grids: [{ id: 'hidden', kind: 'columns', count: 2, gutter: 8, margin: 8, visible: false }] }} width={100} height={100} />);
    expect(container.firstChild).toBeNull();
    rerender(<GuidesOverlay screen={{ grids: [{ id: 'tiny', kind: 'columns', count: 4, gutter: 30, margin: 0 }] }} width={60} height={60} />);
    expect(screen.getByTestId('guides-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('guide-grid')).toBeNull();
  });

  it('draws a single guide without measurement lines and scales ruler ticks to the frame', () => {
    const { rerender } = render(<GuidesOverlay screen={{ guides: [{ id: 'only', axis: 'x', position: 10 }] }} width={100} height={100} ruler={16} />);
    expect(screen.queryByTestId('guide-measurements')).toBeNull();
    rerender(<GuidesOverlay screen={{ guides: [{ id: 'only', axis: 'x', position: 10 }] }} width={20_000} height={100} />);
    expect(screen.getByTestId('guide-ruler-x')).toHaveTextContent('20000');
  });

  it('uses the snap port for derived and explicit measurement labels', () => {
    const measure = vi.fn<CanvasSnapPort['measure']>(() => ({
      dx: 120, dy: 0, distance: 120, angle: 0, label: 'snapped 120',
    }));
    const snap: CanvasSnapPort = { snap: () => ({ x: 0, y: 0, hits: [] }), measure };
    render(<GuidesOverlay screen={screenWithGuides} width={800} height={600} snap={snap}
      measurements={[{ from: { x: 10, y: 10 }, to: { x: 130, y: 10 } }]} />);
    expect(measure).toHaveBeenCalledWith({ from: { x: 100, y: 40 }, to: { x: 220, y: 40 } });
    expect(measure).toHaveBeenCalledWith({ from: { x: 10, y: 10 }, to: { x: 130, y: 10 } });
    expect(screen.getByTestId('guide-measurements')).toHaveTextContent('snapped 120');
  });

  it('falls back to local measurement when no snap port is supplied', () => {
    render(<GuidesOverlay screen={screenWithGuides} width={800} height={600} />);
    expect(screen.getByTestId('guide-measurements')).toHaveTextContent('120 px');
  });
});

it('returns grid edges in order on the visible axis only', () => {
  const grid = { id: 'columns', kind: 'columns' as const, count: 2, gutter: 10, margin: 5 };
  expect(gridAnchorEdges(grid, 'x', 100)).toStrictEqual([5, 45, 55, 95]);
  expect(gridAnchorEdges(grid, 'y', 100)).toStrictEqual([]);
  expect(gridAnchorEdges({ ...grid, visible: false }, 'x', 100)).toStrictEqual([]);
  expect(gridAnchorEdges(grid, 'x', 0)).toStrictEqual([]);
});

it('requires two positive finite dimensions for guide geometry', () => {
  expect(validOverlaySize(1, 1)).toBe(true);
  expect(validOverlaySize(0, 1)).toBe(false);
  expect(validOverlaySize(1, -1)).toBe(false);
  expect(validOverlaySize(Infinity, 1)).toBe(false);
  expect(validOverlaySize(1, NaN)).toBe(false);
});
