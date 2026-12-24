import { formatChartColumn, type ChartSpec } from '@jini-ai/core/contracts/charts';
import { Cell, Pie, PieChart as RechartsPieChart, Tooltip } from 'recharts';
import { createChartConfig, formatChartValue, type ChartNumberFormat } from './chart-config.js';
import { ChartContainer, ChartTooltipContent } from './chart.js';
import { cueOutline } from './chart-tokens.js';

interface PieDatum {
  readonly name: string;
  readonly value: number;
}

interface PieChartProps {
  readonly data: readonly PieDatum[];
  readonly color?: string;
  readonly title?: string;
  readonly description?: string;
  readonly format?: ChartNumberFormat;
  readonly columnSpec?: ChartSpec | undefined;
}

export function PieChart({ data, color, title: suppliedTitle, description: suppliedDescription, format, columnSpec }: PieChartProps) {
  const title = suppliedTitle ?? "Distribution";
  const slices = data.map((entry, index) => ({ ...entry, _jiniChartKey: `slice-${index}` }));
  const config = createChartConfig({ series: slices.map((entry) => ({ key: entry._jiniChartKey, label: entry.name, value: entry.value })) }, { color });
  const total = data.reduce((sum, entry) => sum + entry.value, 0);
  const key = columnSpec?.series[0]?.key;
  const formatted = columnSpec && key ? formatChartColumn({ spec: columnSpec, key, value: total }) : undefined;
  const description = suppliedDescription ?? `Donut chart with ${data.length} categories. Total: ${formatted ?? formatChartValue({ value: total }, { format })}. Values are listed in the legend.`;
  return (
    <ChartContainer config={config} title={title} titleVisible={suppliedTitle !== undefined} description={description} format={format} columnSpec={columnSpec}>
      <RechartsPieChart accessibilityLayer title={title} desc={description} margin={{ top: 12, right: 12, bottom: 12, left: 12 }}>
        <Tooltip content={<ChartTooltipContent />} isAnimationActive={false} />
        {/* Animation off by default — same reasoning as bar-chart.tsx's `Bar`. */}
        <Pie data={slices} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius="55%" outerRadius="78%" paddingAngle={3} cornerRadius={5} stroke="none" label={false} labelLine={false} isAnimationActive={false}>
          {slices.map((entry) => (
            <Cell key={entry._jiniChartKey} fill={config[entry._jiniChartKey]!.color} {...cueOutline({ cue: config[entry._jiniChartKey]!.cue })} />
          ))}
        </Pie>
        <text x="50%" y="50%" textAnchor="middle" dominantBaseline="middle" className="jini-chart-total" aria-hidden="true">
          <tspan x="50%" dy="-0.2em">{formatted ?? formatChartValue({ value: total }, { notation: 'compact', format })}</tspan>
          <tspan x="50%" dy="1.8em" className="jini-chart-total-label">Total</tspan>
        </text>
      </RechartsPieChart>
    </ChartContainer>
  );
}
