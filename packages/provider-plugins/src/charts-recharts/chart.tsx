import { createContext, useContext, useId, type ReactElement, type ReactNode } from 'react';
import { ResponsiveContainer } from 'recharts';
import { formatChartValue, type ChartConfig, type ChartNumberFormat } from './chart-config.js';
import { CHART_PRIMARY_COLOR } from './chart-tokens.js';

const ChartContext = createContext<ChartConfig>({});
/** The spec's number format, so tooltip and legend values read like the axis ticks. */
const ChartFormatContext = createContext<ChartNumberFormat | undefined>(undefined);

interface ChartContainerProps {
  readonly config: ChartConfig;
  readonly title: string;
  readonly description: string;
  /** Show the title as a visible heading. Only titles the spec supplied qualify; a derived name is not worth the room. */
  readonly titleVisible?: boolean | undefined;
  readonly format?: ChartNumberFormat | undefined;
  readonly children: ReactElement;
}

/** Shared, measurable chart frame with an accessible caption and a wrapping legend. */
export function ChartContainer({ config, title, description, titleVisible = false, format, children }: ChartContainerProps): ReactElement {
  const id = useId();
  return (
    <ChartContext.Provider value={config}>
      <ChartFormatContext.Provider value={format}>
      <figure data-chart-provider="plugin.recharts" className="jini-chart" aria-label={title} aria-describedby={`${id}-description`}>
        <figcaption className={titleVisible ? 'jini-chart-caption jini-chart-caption--visible' : 'jini-chart-caption'}>
          <span className="jini-chart-title">{title}</span>
          <span id={`${id}-description`} className="jini-chart-description">{description}</span>
        </figcaption>
        {/* The plot gives up height to the legend instead of pushing it out of the card. */}
        <div className="jini-chart-plot">
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            {children}
          </ResponsiveContainer>
        </div>
        <ChartLegendContent />
      </figure>
      </ChartFormatContext.Provider>
    </ChartContext.Provider>
  );
}

interface ChartTooltipEntry {
  readonly dataKey?: unknown;
  readonly name?: string | number;
  readonly value?: unknown;
  readonly color?: string;
  readonly type?: string;
  readonly payload?: { readonly _jiniChartKey?: string };
}

interface ChartTooltipContentProps {
  readonly active?: boolean;
  readonly label?: ReactNode;
  readonly payload?: readonly ChartTooltipEntry[];
}

function resolveTooltipSeries(
  { config, entry }: { readonly config: ChartConfig; readonly entry: ChartTooltipEntry },
  _options: Record<string, never> = {},
): { readonly key: string; readonly series: ChartConfig[string] | undefined } {
  // Pie names may repeat; its internal key keeps swatches tied to the actual slice.
  const dataKey = String(entry.dataKey ?? entry.name);
  const key = Object.hasOwn(config, dataKey) ? dataKey : entry.payload?._jiniChartKey ?? dataKey;
  const series = Object.hasOwn(config, key) ? config[key] : undefined;
  return { key, series };
}

/** Shadcn-style tooltip card; series config owns both labels and swatch colors. */
export function ChartTooltipContent({ active, label, payload = [] }: ChartTooltipContentProps): ReactElement | null {
  const config = useContext(ChartContext);
  const format = useContext(ChartFormatContext);
  const entries = payload.filter((entry) => entry.type !== 'none' && entry.value != null);
  if (!active || entries.length === 0) return null;
  return (
    <div className="jini-chart-tooltip" role="tooltip" aria-live="polite" aria-atomic="true">
      {label != null && <div className="jini-chart-tooltip-label">{label}</div>}
      <div className="jini-chart-tooltip-items">
        {entries.map((entry, index) => {
          const { key, series } = resolveTooltipSeries({ config, entry });
          return (
            <div className="jini-chart-tooltip-item" key={`${key}-${index}`}>
              <span className="jini-chart-swatch" style={{ backgroundColor: series?.color ?? entry.color ?? CHART_PRIMARY_COLOR }} aria-hidden="true" />
              <span className="jini-chart-tooltip-name">{series?.label ?? String(entry.name ?? entry.dataKey ?? 'Value')}</span>
              <span className="jini-chart-tooltip-value">{formatChartValue({ value: entry.value }, { format })}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Compact named legend; pie values remain readable without hover or outside labels. */
export function ChartLegendContent(): ReactElement | null {
  const config = useContext(ChartContext);
  const format = useContext(ChartFormatContext);
  const entries = Object.entries(config);
  if (entries.length === 0) return null;
  return (
    <ul className="jini-chart-legend" aria-label="Chart legend">
      {entries.map(([key, series]) => (
        <li className="jini-chart-legend-item" key={key}>
          <span className="jini-chart-swatch" style={{ backgroundColor: series.color }} aria-hidden="true" />
          <span>{series.label}</span>
          {series.value !== undefined && <span className="jini-chart-legend-value">{formatChartValue({ value: series.value }, { format })}</span>}
        </li>
      ))}
    </ul>
  );
}
