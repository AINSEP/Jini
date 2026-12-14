import { useId } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, Tooltip, XAxis, YAxis } from 'recharts';
import { CHART_ACTIVE_DOT, CHART_AXIS_PROPS, CHART_GRID_STROKE } from './chart-tokens.js';
import { createChartConfig, createTickFormatter, resolveSeries, niceYAxis, type CartesianChartProps } from './chart-config.js';
import { AXIS_TITLE_SIZE, xAxisTitle, yAxisTitle } from './axes.js';
import { ChartContainer, ChartTooltipContent } from './chart.js';


export function LineChart({ data, categoryKey, valueKey, series, color, label, title = `${valueKey} by ${categoryKey}`, description = `Line chart with ${data.length} points. Use arrow keys to explore values.`, xAxisLabel, yAxisLabel, format }: CartesianChartProps) {
  const gradientPrefix = `jini-chart-area-${useId().replace(/:/g, '')}`;
  const plotted = resolveSeries({ series, valueKey, label, color });
  const config = createChartConfig({ series: plotted });
  const nice = niceYAxis({ data, valueKeys: plotted.map((entry) => entry.key) });
  // A lone series keeps its soft area fill; several overlapping fills would muddy each other.
  const filled = plotted.length === 1;
  return (
    <ChartContainer config={config} title={title} description={description} format={format}>
      <ComposedChart data={data as Record<string, unknown>[]} accessibilityLayer title={title} desc={description} margin={{ top: 16, right: 12, bottom: 8, left: 0 }}>
        {filled && (
          <defs>
            <linearGradient id={gradientPrefix} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={config[plotted[0]!.key]!.color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={config[plotted[0]!.key]!.color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
        )}
        <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} strokeOpacity={0.6} vertical={false} />
        {/* Same reasoning as bar-chart.tsx: thin only overlapping labels, keep the first and last. */}
        <XAxis dataKey={categoryKey} interval="preserveStartEnd" minTickGap={8} height={30 + (xAxisLabel ? AXIS_TITLE_SIZE : 0)} {...CHART_AXIS_PROPS} {...xAxisTitle({ label: xAxisLabel })} />
        <YAxis {...CHART_AXIS_PROPS} tickFormatter={createTickFormatter({ format })} width={48 + (yAxisLabel ? AXIS_TITLE_SIZE : 0)} {...nice} {...yAxisTitle({ label: yAxisLabel })} />
        {/* Recharts deduplicates by dataKey before rendering custom content. Preserve the two
            graphical items here so the decorative area cannot displace the line's tooltip. */}
        <Tooltip cursor={{ stroke: CHART_GRID_STROKE, strokeDasharray: '3 3' }} content={<ChartTooltipContent />} payloadUniqBy={(entry) => entry.graphicalItemId} isAnimationActive={false} />
        {/* Animation off by default — same reasoning as bar-chart.tsx's `Bar`. */}
        {/* The area is decorative: one tooltip entry and one active dot belong to the line. */}
        {filled && <Area type="monotone" dataKey={plotted[0]!.key} stroke="none" fill={`url(#${gradientPrefix})`} tooltipType="none" legendType="none" activeDot={false} isAnimationActive={false} />}
        {plotted.map((entry) => (
          <Line key={entry.key} type="monotone" dataKey={entry.key} stroke={config[entry.key]!.color} strokeWidth={2.5} dot={false} activeDot={CHART_ACTIVE_DOT} isAnimationActive={false} />
        ))}
      </ComposedChart>
    </ChartContainer>
  );
}
