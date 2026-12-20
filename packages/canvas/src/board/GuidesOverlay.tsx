import { useId } from 'react';
import type { CanvasGrid, CanvasScreen } from '../contracts.js';
import type { BoardViewport, CanvasSnapAxis } from './ports.js';

export interface GuidesOverlayProps {
  readonly screen: Pick<CanvasScreen, 'guides' | 'grids'>;
  /** Dimensions in document CSS pixels, before the frame and board transforms. */
  readonly width: number;
  readonly height: number;
  readonly showRulers?: boolean;
}

function Grid({ grid, width, height }: { grid: CanvasGrid; width: number; height: number }) {
  const pattern = useId();
  const color = grid.color ?? '#6486dc';
  // A square grid can have thousands of lines. Repeat a single SVG tile.
  if (grid.kind === 'square') return <g opacity={0.4}>
    <defs><pattern id={pattern} width={grid.step} height={grid.step} patternUnits="userSpaceOnUse">
      <path d={`M 0 ${grid.step} V 0 H ${grid.step}`} fill="none" stroke={color} />
    </pattern></defs>
    <rect width={width} height={height} fill={`url(#${pattern})`} />
  </g>;

  const columns = grid.kind === 'columns';
  const span = columns ? width : height;
  const track = (span - 2 * grid.margin - (grid.count - 1) * grid.gutter) / grid.count;
  // The scene driver can resize a card after a grid was saved.
  if (track <= 0) return null;
  return <g fill={color} opacity={0.18}>
    {Array.from({ length: grid.count }, (_, index) => {
      const start = grid.margin + index * (track + grid.gutter);
      return columns
        ? <rect key={index} x={start} width={track} height={height} />
        : <rect key={index} y={start} width={width} height={track} />;
    })}
  </g>;
}

function Ruler({ span, vertical = false }: { span: number; vertical?: boolean }) {
  const step = Math.max(50, Math.ceil(span / 5000) * 50);
  return <g transform={vertical ? 'translate(0 18) rotate(90)' : 'translate(18 0)'}>
    <rect width={span} height={18} y={vertical ? -18 : 0} fill="#f1f4fa" />
    <g fill="#253657" fontSize={10} fontFamily="sans-serif" transform={vertical ? 'translate(0 -18)' : undefined}>
      {Array.from({ length: Math.max(0, Math.floor((span + 18) / step)) }, (_, index) => {
        const value = (index + 1) * step;
        const position = value - 18;
        return <g key={position} transform={`translate(${position} 0)`}>
          <path d="M 0 12 V 18" stroke="currentColor" />
          <text x={2} y={11}>{value}</text>
        </g>;
      })}
    </g>
  </g>;
}

/** Draw screen-local alignment overlays without capturing pointer input. */
export function GuidesOverlay({ screen, width, height, showRulers = false }: GuidesOverlayProps) {
  const grids = screen.grids?.filter(grid => grid.visible !== false) ?? [];
  const guides = screen.guides ?? [];
  // Rulers are independent of saved guide and grid metadata.
  if (!showRulers && grids.length === 0 && guides.length === 0) return null;

  return <svg data-canvas-guides="" aria-hidden="true" width={width} height={height}
    style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
    {grids.map(grid => <Grid key={grid.id} grid={grid} width={width} height={height} />)}
    {guides.map(({ id, axis, position, color }) => {
      const vertical = axis === 'x';
      // Omit lines outside their owning screen even when its frame was resized.
      if (position < 0 || position > (vertical ? width : height)) return null;
      return <line key={id} data-canvas-guide={id} stroke={color ?? '#315bbc'} {...(vertical
        ? { x1: position, x2: position, y2: height }
        : { y1: position, y2: position, x2: width })} />;
    })}
    {showRulers && <g data-canvas-rulers="">
      <rect width={18} height={18} fill="#dce4f3" />
      <Ruler span={Math.max(0, width - 18)} />
      <Ruler span={Math.max(0, height - 18)} vertical />
    </g>}
  </svg>;
}

export interface DragGuides {
  readonly viewport: BoardViewport;
  readonly lines: readonly { axis: CanvasSnapAxis; position: number }[];
  readonly gaps: readonly { axis: CanvasSnapAxis; start: number; end: number; cross: number; distance: number }[];
}

export function DragGuidesOverlay({ viewport, lines, gaps }: DragGuides) {
  const at = (axis: CanvasSnapAxis, position: number) => (position + viewport[axis]) * viewport.zoom;
  // Paint over the scene driver's drawing canvases while letting pointer input reach them.
  return <svg data-canvas-drag-guides="" aria-hidden="true" width="100%" height="100%"
    style={{ position: 'absolute', inset: 0, zIndex: 3, overflow: 'hidden', pointerEvents: 'none' }}>
    {lines.map(({ axis, position }) => {
      const coordinate = at(axis, position);
      return <line key={`${axis}:${position}`} stroke="#315bbc" {...(axis === 'x'
        ? { x1: coordinate, x2: coordinate, y2: '100%' }
        : { y1: coordinate, y2: coordinate, x2: '100%' })} />;
    })}
    {gaps.map(({ axis, start, end, cross, distance }) => {
      const first = at(axis, start);
      const last = at(axis, end);
      const side = at(axis === 'x' ? 'y' : 'x', cross);
      const middle = (first + last) / 2;
      const [x, y] = axis === 'x' ? [middle, side] : [side, middle];
      return <g key={`${axis}:${start}:${end}`}>
        <line stroke="#315bbc" {...(axis === 'x'
          ? { x1: first, x2: last, y1: side, y2: side }
          : { x1: side, x2: side, y1: first, y2: last })} />
        <text data-canvas-drag-gap="" x={x} y={y - 4} textAnchor="middle" fill="#203c8e" stroke="white"
          strokeWidth={3} paintOrder="stroke" fontSize={12}>{Number(distance.toFixed(2))}</text>
      </g>;
    })}
  </svg>;
}
