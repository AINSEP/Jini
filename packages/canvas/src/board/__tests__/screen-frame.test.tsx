import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ScreenFrame, ScreenMarks } from '../ScreenFrame.js';

const element = { id: 'start', kind: 'screen' as const, x: 0, y: 0, width: 400, height: 300 };

it('overlays grids, guides and snap measurements on a scaled screen frame', () => {
  const measure = vi.fn(() => ({ dx: 0, dy: 0, distance: 0, angle: 0, label: '0 px' }));
  render(<ScreenFrame
    screen={{
      id: 'start', html: '<p>Hello</p>', viewportWidth: 400, width: 400, height: 300, x: 0, y: 0,
      grids: [{ id: 'columns', kind: 'columns', count: 2, gutter: 8, margin: 16 }],
      guides: [{ id: 'middle', axis: 'x', position: 200 }, { id: 'left', axis: 'x', position: 20 }],
    }}
    element={element} body="<p>Hello</p>"
    snap={{ snap: () => ({ x: 0, y: 0, hits: [] }), measure }}
    measurements={[{ id: 'drag', from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }]}
  />);
  expect(screen.getByTestId('guides-overlay')).toBeInTheDocument();
  expect(screen.getByTestId('guide-grid')).toBeInTheDocument();
  expect(screen.getAllByTestId('guide-line')).toHaveLength(2);
  expect(measure).toHaveBeenCalledWith({ from: { x: 20, y: 40 }, to: { x: 200, y: 40 } });
  expect(measure).toHaveBeenCalledWith({ from: { x: 0, y: 0 }, to: { x: 10, y: 0 } });
});

it('renders only the offline document when a screen has no grid, guide or measurement', () => {
  render(<ScreenFrame
    screen={{ id: 'start', html: '', viewportWidth: 400, width: 400, height: 300, x: 0, y: 0 }}
    element={element} body="<p>Hello</p>"
  />);
  expect(screen.queryByTestId('guides-overlay')).toBeNull();
  expect(screen.getByTitle('Design screen')).toBeInTheDocument();
});

it('draws every board mark kind and its label', () => {
  const { container } = render(<ScreenMarks width={200} height={100} marks={[
    { id: 'box', kind: 'box', x: 1, y: 2, width: 3, height: 4 },
    { id: 'circle', kind: 'circle', x: 5, y: 6, width: 7, height: 8 },
    { id: 'highlight', kind: 'highlight', x: 9, y: 10, width: 11, height: 12, color: '#123456' },
    { id: 'arrow', kind: 'arrow', x: 13, y: 14, width: 15, height: 16, text: 'open' },
    { id: 'note', kind: 'note', x: 17, y: 18, text: 'note' },
  ]} />);
  expect(container.querySelectorAll('rect')).toHaveLength(2);
  expect(container.querySelectorAll('ellipse')).toHaveLength(1);
  expect(container.querySelectorAll('line')).toHaveLength(1);
  expect(container.querySelectorAll('text')).toHaveLength(2);
});
