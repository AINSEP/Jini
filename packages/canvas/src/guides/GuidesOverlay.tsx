import type { CSSProperties, ReactElement } from 'react';
import type { CanvasGrid, CanvasGuide, CanvasScreen } from '../contracts.js';
import { gridTracks } from './grid.js';
import { guideMeasurements, measurePoints } from './measure.js';
import type { CanvasMeasurement, CanvasMeasurementLine, CanvasSnapPort } from './ports.js';

export interface GuidesOverlayProps {
  readonly screen: Pick<CanvasScreen, 'grids' | 'guides'>;
  readonly width: number;
  readonly height: number;
  /** Ruler thickness in screen pixels. Clamped so a tiny frame still renders content. */
  readonly ruler?: number;
  /** Explicit measurement lines, for example the live drag distance. */
  readonly measurements?: readonly CanvasMeasurementLine[];
  readonly snap?: CanvasSnapPort;
}

const GRID_COLOR = '#3b82f680';
const GUIDE_COLOR = '#e5484d';
const MEASURE_COLOR = '#e5484d';
const RULER_BACKGROUND = 'rgba(255, 255, 255, 0.92)';
const RULER_LINE = '#cbd5e1';
const RULER_TEXT = '#475569';

interface GradientLayer {
  readonly image: string;
  readonly size: string;
  readonly position: string;
}

function gridColor(grid: CanvasGrid): string {
  return grid.color ?? GRID_COLOR;
}

function gridLayer(grid: CanvasGrid, span: number, axis: 'x' | 'y'): GradientLayer | undefined {
  const tracks = gridTracks(grid, span);
  if (!tracks) return undefined;
  const { available, size, period, start } = tracks;
  const direction = axis === 'x' ? 'right' : 'bottom';
  return {
    image: `repeating-linear-gradient(to ${direction}, ${gridColor(grid)} 0 ${size}px, transparent ${size}px ${period}px)`,
    size: axis === 'x' ? `${available}px 100%` : `100% ${available}px`,
    position: axis === 'x' ? `${start}px 0` : `0 ${start}px`,
  };
}

/** Grid layers are pure CSS gradients so the overlay needs no vendor or canvas context. */
export function gridStyle(grid: CanvasGrid, { width, height }: { readonly width: number; readonly height: number }): CSSProperties | undefined {
  if (grid.visible === false) return undefined;
  const layers = [
    grid.kind === 'rows' ? undefined : gridLayer(grid, width, 'x'),
    grid.kind === 'columns' ? undefined : gridLayer(grid, height, 'y'),
  ].filter((layer): layer is GradientLayer => layer !== undefined);
  if (!layers.length) return undefined;
  return {
    position: 'absolute', inset: 0, pointerEvents: 'none',
    backgroundImage: layers.map(layer => layer.image).join(', '),
    backgroundSize: layers.map(layer => layer.size).join(', '),
    backgroundPosition: layers.map(layer => layer.position).join(', '),
    backgroundRepeat: layers.map(() => 'no-repeat').join(', '),
  };
}

function GridLayer({ grid, width, height }: { grid: CanvasGrid; width: number; height: number }): ReactElement | null {
  const style = gridStyle(grid, { width, height });
  return style ? <div aria-hidden="true" data-testid="guide-grid" data-grid-kind={grid.kind} style={style} /> : null;
}

function stepFor(span: number): number {
  const target = span / 10;
  return [10, 20, 25, 50, 100, 200, 250, 500, 1000].find(step => step >= target) ?? 1000;
}

function ticks(span: number): readonly number[] {
  const step = stepFor(span);
  const positions: number[] = [];
  for (let position = 0; position <= span; position += step) positions.push(position);
  return positions;
}

function Ruler({ axis, span, size }: { axis: 'x' | 'y'; span: number; size: number }): ReactElement {
  const horizontal = axis === 'x';
  const frame: CSSProperties = horizontal
    ? { left: 0, top: 0, width: span, height: size, borderBottom: `1px solid ${RULER_LINE}` }
    : { left: 0, top: 0, width: size, height: span, borderRight: `1px solid ${RULER_LINE}` };
  return <div aria-hidden="true" data-testid={`guide-ruler-${axis}`} style={{
    position: 'absolute', overflow: 'hidden', background: RULER_BACKGROUND, color: RULER_TEXT,
    fontSize: 9, lineHeight: '9px', ...frame,
  }}>
    {ticks(span).map(position => <span key={position} style={horizontal
      ? { position: 'absolute', left: position, top: 0, height: size, paddingLeft: 2, borderLeft: `1px solid ${RULER_LINE}` }
      : { position: 'absolute', top: position, left: 0, width: size, paddingTop: 1, borderTop: `1px solid ${RULER_LINE}` }}>{position}</span>)}
  </div>;
}

function GuideLine({ guide, width, height }: { guide: CanvasGuide; width: number | string; height: number | string }): ReactElement {
  const vertical = guide.axis === 'x';
  const frame: CSSProperties = vertical
    ? { left: guide.position, top: 0, width: 1, height }
    : { top: guide.position, left: 0, height: 1, width };
  return <div aria-hidden="true" data-testid="guide-line" data-guide-axis={guide.axis}
    style={{ position: 'absolute', pointerEvents: 'none', background: guide.color ?? GUIDE_COLOR, ...frame }} />;
}

/** Drag matches span the board, including the space between screen frames. */
export function SmartGuides({ guides }: { guides: readonly CanvasGuide[] }): ReactElement | null {
  if (!guides.length) return null;
  return <div data-testid="smart-guides" style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', zIndex: 1 }}>
    {guides.map(guide => <GuideLine key={guide.id} guide={guide} width="100%" height="100%" />)}
  </div>;
}

function describe({ line, snap }: { line: CanvasMeasurementLine; snap?: CanvasSnapPort | undefined }): CanvasMeasurement {
  return snap ? snap.measure({ from: line.from, to: line.to }) : measurePoints(line);
}

function Measurements({ lines, width, height, snap }: {
  lines: readonly CanvasMeasurementLine[]; width: number; height: number; snap?: CanvasSnapPort | undefined;
}): ReactElement {
  return <svg aria-hidden="true" data-testid="guide-measurements" width={width} height={height}
    style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible' }}>
    {lines.map((line, index) => {
      const value = describe({ line, snap });
      const middle = { x: (line.from.x + line.to.x) / 2, y: (line.from.y + line.to.y) / 2 };
      return <g key={line.id ?? index}>
        <line x1={line.from.x} y1={line.from.y} x2={line.to.x} y2={line.to.y}
          stroke={MEASURE_COLOR} strokeWidth={1} strokeDasharray="3 2" />
        <text x={middle.x + 4} y={middle.y - 4} fill={MEASURE_COLOR} fontSize={10}>{value.label}</text>
      </g>;
    })}
  </svg>;
}

// Reject dimensions that cannot produce meaningful guide or ruler positions.
export function validOverlaySize(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

export function GuidesOverlay({
  screen, width, height, ruler = 24, measurements = [], snap,
}: GuidesOverlayProps): ReactElement | null {
  if (!validOverlaySize(width, height)) return null;
  const grids = (screen.grids ?? []).filter(grid => grid.visible !== false);
  const guides = screen.guides ?? [];
  const lines = [...guideMeasurements({ guides, ruler }), ...measurements];
  if (grids.length + guides.length + lines.length === 0) return null;
  const rulerSize = Math.max(0, Math.min(ruler, width / 2, height / 2));
  return <div data-testid="guides-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
    {grids.map(grid => <GridLayer key={grid.id} grid={grid} width={width} height={height} />)}
    {guides.map(guide => <GuideLine key={guide.id} guide={guide} width={width} height={height} />)}
    {lines.length ? <Measurements lines={lines} width={width} height={height} {...(snap ? { snap } : {})} /> : null}
    <Ruler axis="x" span={width} size={rulerSize} />
    <Ruler axis="y" span={height} size={rulerSize} />
  </div>;
}
