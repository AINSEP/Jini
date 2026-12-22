import type { ChartData, ChartType } from './schema.js';

type Points = ChartData['points'];

/** A pie cannot show a negative share or an all-zero total. Those stay bars so no value is lost. */
export function drawnChartType(type: ChartType, points: Points): ChartType {
  const shares = points.every(({ value }) => value >= 0) && points.some(({ value }) => value > 0);
  return type === 'pie' && !shares ? 'bar' : type;
}

/** Vertical position of a value in a plot that always includes zero: 0 is the top, 1 the bottom. */
export function valueScale(points: Points) {
  const maximum = Math.max(0, ...points.map(({ value }) => value));
  const minimum = Math.min(0, ...points.map(({ value }) => value));
  // Dividing by the largest magnitude keeps the span finite for very large values.
  const scale = Math.max(Math.abs(maximum), Math.abs(minimum), Number.MIN_VALUE);
  return (value: number) => (maximum / scale - value / scale) / (maximum / scale - minimum / scale || 1);
}

/** Slices share the theme accent, fading in legend order, so they work with any theme. */
export const sliceAlpha = (index: number, count: number) => 1 - .75 * index / count;

/** Slice edges as fractions of a turn, clockwise from the top. */
export function pieSlices(points: Points) {
  const largest = Math.max(...points.map(({ value }) => value));
  const total = points.reduce((sum, { value }) => sum + value / largest, 0);
  let used = 0;
  return points.map(({ value }, index) => {
    const from = used;
    used += value / largest / total;
    return { from, to: used, alpha: sliceAlpha(index, points.length) };
  });
}
