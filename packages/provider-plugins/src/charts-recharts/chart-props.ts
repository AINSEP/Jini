/** Pure translation of a generic chart spec into the props the Recharts chart components take. */
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import type { CartesianChartProps, ChartNumberFormat } from './chart-config.js';

/** `{ [key]: value }`, or nothing when the value is absent (`exactOptionalPropertyTypes` forbids explicit undefined). */
export function optionalProp<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]: V });
}

/** The spec's value format: the y axis' own wins over the chart-wide one. */
export function specFormat(spec: ChartSpec): ChartNumberFormat | undefined {
  return spec.axes?.y?.format ?? spec.format;
}

/** Props every kind shares; the first series names the value key (pie takes only one). */
export function sharedChartProps(spec: ChartSpec) {
  const series = spec.series[0]!;
  return {
    data: spec.data, categoryKey: spec.categoryKey!, valueKey: series.key,
    ...optionalProp('color', series.color), ...optionalProp('label', series.label),
    ...optionalProp('title', spec.title), ...optionalProp('description', spec.description),
    ...optionalProp('format', specFormat(spec)),
  };
}

/** Pie slices: one per row, named by the category column. */
export function pieSlices(spec: ChartSpec): { name: string; value: number }[] {
  const key = spec.series[0]!.key;
  return spec.data.map((row) => ({ name: String(row[spec.categoryKey!] ?? ''), value: row[key] as number }));
}

/** Props for bar and line: every series plus the axis titles the spec supplied. */
export function cartesianChartProps(spec: ChartSpec): CartesianChartProps {
  return {
    ...sharedChartProps(spec), series: spec.series,
    ...optionalProp('xAxisLabel', spec.axes?.x?.label), ...optionalProp('yAxisLabel', spec.axes?.y?.label),
  };
}
