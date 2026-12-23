import { useId } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, Tooltip, YAxis } from 'recharts';
import { CHART_ACTIVE_DOT, CHART_AXIS_PROPS, CHART_GRID_STROKE } from './chart-tokens.js';
import { createChartConfig, niceYAxis, resolveSeries, type CartesianChartProps, type ChartSeries } from './chart-config.js';
import { CategoryXAxis, valueAxisSpec } from './axes.js';
import { ChartContainer, ChartTooltipContent, SeriesMarker } from './chart.js';

/** A line is solid with no resting points until the palette repeats; then it is dashed and marked. */
function cueLineProps({ color, cue }: ChartSeries) {
  if (!cue) return {};
  return {
    strokeDasharray: cue.dash,
    dot: ({ cx, cy, index }: { cx?: number | undefined; cy?: number | undefined; index?: number | undefined }) => (
      cx == null || cy == null ? <g key={index} /> : <SeriesMarker key={index} cx={cx} cy={cy} color={color} shape={cue.shape} />
    ),
  };
}

export function LineChart({ data, categoryKey, valueKey, series, color, label, title: suppliedTitle, description = `Line chart with ${data.length} points. Use arrow keys to explore values.`, xAxisLabel, yAxisLabel, format, columnSpec }: CartesianChartProps) {
  const title = suppliedTitle ?? `${valueKey} by ${categoryKey}`;
  const gradientId = `jini-chart-area-${useId().replace(/:/g, '')}`;
  const plotted = resolveSeries({ series, valueKey, label, color });
  const config = createChartConfig({ series: plotted });
  const valueAxis = valueAxisSpec({ nice: niceYAxis({ data, valueKeys: plotted.map((entry) => entry.key) }), format, title: yAxisLabel, columnSpec });
  // A lone series keeps its soft area fill; several overlapping fills would muddy each other.
  const filled = plotted.length === 1;
  const first = config[plotted[0]!.key]!.color;
  return (
    <ChartContainer config={config} title={title} titleVisible={suppliedTitle !== undefined} description={description} format={format} columnSpec={columnSpec}>
      <ComposedChart data={data as Record<string, unknown>[]} accessibilityLayer title={title} desc={description} margin={{ top: 16, right: 12, bottom: 8, left: 0 }}>
        {filled && (
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={first} stopOpacity={0.22} />
              <stop offset="100%" stopColor={first} stopOpacity={0.02} />
            </linearGradient>
          </defs>
        )}
        <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} strokeOpacity={0.6} vertical={false} />
        {/* Same reasoning as bar-chart.tsx: thin only overlapping labels, keep the first and last. Here each label sits on its point, on one line, so a label is skipped only where it would collide. */}
        <CategoryXAxis categoryKey={categoryKey} labels={data.map((row) => String(row[categoryKey] ?? ''))} title={xAxisLabel} valueAxisWidth={valueAxis.width} singleLine />
        <YAxis {...CHART_AXIS_PROPS} {...valueAxis.props} />
        {/* Recharts deduplicates by dataKey before rendering custom content. Preserve the two
            graphical items here so the decorative area cannot displace the line's tooltip. */}
        <Tooltip cursor={{ stroke: CHART_GRID_STROKE, strokeDasharray: '3 3' }} content={<ChartTooltipContent />} payloadUniqBy={(entry) => entry.graphicalItemId} isAnimationActive={false} />
        {/* Animation off by default — same reasoning as bar-chart.tsx's `Bar`. */}
        {/* The area is decorative: one tooltip entry and one active dot belong to the line. */}
        {filled && <Area type="monotone" dataKey={plotted[0]!.key} stroke="none" fill={`url(#${gradientId})`} tooltipType="none" legendType="none" activeDot={false} isAnimationActive={false} />}
        {/* A value between two gaps has no line segment; only a series with gaps draws dots, so it stays visible. */}
        {plotted.map((entry) => (
          <Line key={entry.key} type="monotone" dataKey={entry.key} stroke={config[entry.key]!.color} strokeWidth={2.5} dot={Boolean(columnSpec && data.length === 1) || data.some((row) => row[entry.key] === null)} {...cueLineProps(config[entry.key]!)} activeDot={CHART_ACTIVE_DOT} isAnimationActive={false} />
        ))}
      </ComposedChart>
    </ChartContainer>
  );
}
