import { useId, type ReactElement } from 'react';
import type { CanvasScreen } from '../contracts.js';
import { GuidesOverlay } from '../guides/GuidesOverlay.js';
import type { CanvasMeasurementLine, CanvasSnapPort } from '../guides/ports.js';
import type { BoardMark, BoardSceneElement } from './ports.js';

const policy = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";

export function offlineScreenDocument({ body, viewportWidth }: { body: string; viewportWidth: number }): string {
  // CSP comes before the host-resolved body to block external resources before they can be requested.
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=${viewportWidth}"><style>html,body{margin:0;min-height:100%}</style></head><body>${body}</body></html>`;
}

function ScreenMark({ mark, arrow }: { mark: BoardMark; arrow: string }): ReactElement | null {
  const { x, y, width = 0, height = 0, color = '#c53b36' } = mark;
  if (mark.kind === 'box') return <rect x={x} y={y} width={width} height={height} fill="none" stroke={color} strokeWidth={3} />;
  if (mark.kind === 'circle') return <ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} fill="none" stroke={color} strokeWidth={3} />;
  if (mark.kind === 'highlight') return <rect x={x} y={y} width={width} height={height} fill={color} opacity={0.22} />;
  if (mark.kind === 'arrow') return <line x1={x} y1={y} x2={x + width} y2={y + height} stroke={color} strokeWidth={3} markerEnd={`url(#${arrow})`} />;
  return null;
}

export function ScreenMarks({ marks, width, height }: {
  marks: readonly BoardMark[]; width: number; height: number;
}): ReactElement {
  const arrow = useId();
  return <svg width={width} height={height} aria-hidden="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
    <defs><marker id={arrow} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" fill="context-stroke" />
    </marker></defs>
    {marks.map(mark => <ScreenMark key={mark.id} mark={mark} arrow={arrow} />)}
    {marks.filter(mark => mark.text).map(mark => <text key={mark.id} x={mark.x} y={mark.y + (mark.height ?? 0) + 16} fill={mark.color ?? '#c53b36'}>{mark.text}</text>)}
  </svg>;
}

export function ScreenFrame({ screen, element, body, marks = [], snap, measurements }: {
  screen: CanvasScreen; element: BoardSceneElement; body: string; marks?: readonly BoardMark[];
  snap?: CanvasSnapPort; measurements?: readonly CanvasMeasurementLine[];
}): ReactElement {
  const innerWidth = screen.viewportWidth;
  const scale = element.width / innerWidth;
  const innerHeight = element.height / scale;
  return <div style={{ width: element.width, height: element.height, position: 'relative', overflow: 'hidden', pointerEvents: 'none' }}>
    <div style={{ width: innerWidth, height: innerHeight, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
      <iframe
        title={screen.title ?? 'Design screen'} tabIndex={-1} sandbox=""
        srcDoc={offlineScreenDocument({ body, viewportWidth: innerWidth })}
        style={{ width: innerWidth, height: innerHeight, border: 0, pointerEvents: 'none' }}
      />
      <ScreenMarks marks={marks} width={innerWidth} height={innerHeight} />
      <GuidesOverlay screen={screen} width={innerWidth} height={innerHeight}
        {...(snap ? { snap } : {})} {...(measurements ? { measurements } : {})} />
    </div>
  </div>;
}
