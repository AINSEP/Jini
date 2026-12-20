import type { CanvasVectorItem } from '../contracts.js';

export function VectorCard({ id, path, fill, stroke }: Pick<CanvasVectorItem, 'id' | 'path' | 'fill' | 'stroke'>) {
  return <svg data-vector-card={id} aria-hidden="true" width="100%" height="100%"
    viewBox={`0 0 ${path.viewWidth} ${path.viewHeight}`} preserveAspectRatio="none">
    <path d={path.d} fillRule={path.fillRule} fill={fill} stroke={stroke} strokeWidth={1} />
  </svg>;
}
