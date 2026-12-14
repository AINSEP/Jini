/** Axis title props shared by the bar and line charts. */
import { CHART_AXIS_TICK } from './chart-tokens.js';

/** Room one axis title takes beside or below its axis, in px. */
export const AXIS_TITLE_SIZE = 24;

const TITLE_STYLE = { fill: CHART_AXIS_TICK.fill, fontSize: CHART_AXIS_TICK.fontSize } as const;

/** `label` for the category axis: centered under the ticks. Absent when the spec sets no title. */
export function xAxisTitle({ label }: { readonly label: string | undefined }, _options: Record<string, never> = {}): { readonly label?: object } {
  return label ? { label: { value: label, position: 'insideBottom', offset: 0, ...TITLE_STYLE } } : {};
}

/** `label` for the value axis: rotated, centered along the axis, at its left edge. */
export function yAxisTitle({ label }: { readonly label: string | undefined }, _options: Record<string, never> = {}): { readonly label?: object } {
  return label ? { label: { value: label, angle: -90, position: 'insideLeft', offset: 8, style: { ...TITLE_STYLE, textAnchor: 'middle' } } } : {};
}
