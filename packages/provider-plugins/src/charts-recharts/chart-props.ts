/** Pure translation of a generic chart spec into the props the Recharts chart components take. */
import { chartColumnValue, chartPlotSpec, formatChartColumn, type ChartSpec, type ChartValue } from '@jini-ai/core/contracts/charts';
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
    ...optionalProp('columnSpec', spec.columns ? spec : undefined),
  };
}

/** Pie slices: one per row, named by the category column. */
export function pieSlices(spec: ChartSpec): { name: string; value: number }[] {
  const key = spec.series[0]!.key;
  return spec.data.flatMap(row => {
    const value = chartColumnValue({ spec, key, value: row[key] });
    if (value === null && spec.columns?.[key]?.missing === 'gap') return [];
    return [{ name: categoryLabel({ spec, row }), value: value as number }];
  });
}

/** Props for bar and line: every series plus the axis titles the spec supplied. */
export function cartesianChartProps(source: ChartSpec): CartesianChartProps {
  const spec = chartPlotSpec({ spec: source });
  return {
    ...sharedChartProps(spec), data: cartesianRows(spec), series: spec.series,
    ...optionalProp('xAxisLabel', spec.axes?.x?.label), ...optionalProp('yAxisLabel', spec.axes?.y?.label),
  };
}

function categoryLabel({ spec, row }: { spec: ChartSpec; row: Record<string, ChartValue> }): string {
  const key = spec.categoryKey!;
  return formatChartColumn({ spec, key, value: row[key] }) ?? String(row[key] ?? '');
}

function cartesianRows(spec: ChartSpec): readonly Record<string, unknown>[] {
  if (!spec.columns) return spec.data;
  return spec.data.map(row => {
    const points = spec.series.map(({ key }) => [key, chartColumnValue({ spec, key, value: row[key] })]);
    const categoryKey = spec.categoryKey!;
    const label = formatChartColumn({ spec, key: categoryKey, value: row[categoryKey] });
    return { ...row, ...Object.fromEntries(points), ...(label === undefined ? {} : { [categoryKey]: label }) };
  });
}
