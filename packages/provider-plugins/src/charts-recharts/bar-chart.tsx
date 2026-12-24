import { Bar, BarChart as RechartsBarChart, CartesianGrid, Tooltip, YAxis } from 'recharts';
import { CHART_AXIS_PROPS, CHART_CURSOR, CHART_GRID_STROKE, cueOutline } from './chart-tokens.js';
import { createChartConfig, niceYAxis, resolveSeries, type CartesianChartProps } from './chart-config.js';
import { CategoryXAxis, valueAxisSpec } from './axes.js';
import { ChartContainer, ChartTooltipContent } from './chart.js';

export function BarChart({ data, categoryKey, valueKey, series, color, label, title: suppliedTitle, description = `Bar chart with ${data.length} categories. Use arrow keys to explore values.`, xAxisLabel, yAxisLabel, format, columnSpec }: CartesianChartProps) {
  const title = suppliedTitle ?? `${valueKey} by ${categoryKey}`;
  const plotted = resolveSeries({ series, valueKey, label, color });
  const config = createChartConfig({ series: plotted });
  const valueAxis = valueAxisSpec({ nice: niceYAxis({ data, valueKeys: plotted.map((entry) => entry.key) }), format, title: yAxisLabel, columnSpec });
  return (
    <ChartContainer config={config} title={title} titleVisible={suppliedTitle !== undefined} description={description} format={format} columnSpec={columnSpec}>
      <RechartsBarChart data={data as Record<string, unknown>[]} accessibilityLayer title={title} desc={description} margin={{ top: 16, right: 12, bottom: 8, left: 0 }} barCategoryGap="24%">
        <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} strokeOpacity={0.6} vertical={false} />
        <CategoryXAxis categoryKey={categoryKey} labels={data.map((row) => String(row[categoryKey] ?? ''))} title={xAxisLabel} valueAxisWidth={valueAxis.width} />
        <YAxis {...CHART_AXIS_PROPS} {...valueAxis.props} />
        <Tooltip cursor={CHART_CURSOR} content={<ChartTooltipContent />} isAnimationActive={false} />
        {/* Animation depends on a `requestAnimationFrame`-driven transition (`react-smooth`); an
            agent-driven surface can redraw a chart on every message, where a re-animate-from-zero
            each time reads as flicker rather than motion, so it's off by default. Rounded data
            end, square at the baseline; capped width so a 2-bar chart is not two slabs. */}
        {plotted.map((entry) => (
          <Bar key={entry.key} dataKey={entry.key} fill={config[entry.key]!.color} {...cueOutline({ cue: config[entry.key]!.cue })} radius={[6, 6, 0, 0]} maxBarSize={40} isAnimationActive={false} />
        ))}
      </RechartsBarChart>
    </ChartContainer>
  );
}
