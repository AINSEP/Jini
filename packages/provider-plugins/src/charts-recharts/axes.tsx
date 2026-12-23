import { chartValueAxisKey, formatChartColumn, type ChartSpec } from '@jini-ai/core/contracts/charts';
/** Axis chrome shared by the bar and line charts: titles, and category labels sized to their band. */
import { Text, useChartWidth, XAxis, type XAxisTickContentProps } from 'recharts';
import { CHART_AXIS_PROPS, CHART_AXIS_TICK } from './chart-tokens.js';
import { createTickFormatter, type ChartNumberFormat } from './chart-config.js';
import { estimateTextWidth, planCategoryLabels, yAxisWidth } from './label-fit.js';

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

/**
 * Gap between a value tick and the plot. Recharts adds a 6px tick length even with tick lines off, so the
 * shared 10px margin used 16 of the 14px `yAxisWidth` keeps and the SVG cut the first digit ("200" read "00").
 */
const VALUE_TICK_MARGIN = 4;

/** Narrowest slot a category label gets before neighbouring labels are skipped. */
const MIN_TICK_WIDTH = 40;
/** Air kept between neighbouring labels' slots. */
const SLOT_GAP = 2;
/** Right plot margin the charts pass to Recharts; the value axis comes on top of the left margin (0). */
const PLOT_MARGIN_X = 12;

/**
 * Binds each " · " separator to the word before it with a no-break space (Recharts breaks lines only
 * on ordinary whitespace), so a narrow band never draws "·" alone on a line. Reported 2026-11-01
 * (host commit 47b4199e0): at 180px "Pages · Published" wrapped as "Pages / · / Publ…". The host's bundle
 * patch bound it to the next word instead, which lengthens the second line and re-truncates
 * "Published" at the ~300px dock width; binding backwards keeps every label that fit before.
 */
function keepSeparatorsAttached(label: string): string {
  return label.replace(/[ \t]+·/g, ' ·');
}

/**
 * Since 2026-12-14 the slot is the band less `SLOT_GAP`, and the "…" comes only when a word is wider than
 * the band even at the smallest type. `style` carries the font size because Recharts measures a label from
 * `style` alone (as a CSS length: a bare number is dropped by the DOM), never from the `fontSize`
 * attribute, so it measured every label at the browser's default 16px and cut "LinkedIn" to "Link…" in a
 * band that held it. The plan (`planCategoryLabels`) picks the size and line count the labels need.
 */
/**
 * Category label sized to its own band: wraps onto up to three lines and ends in "…" (Recharts' own
 * `Text` measuring), so long labels never overlap. When bands are narrower than
 * `MIN_TICK_WIDTH`, every `step`-th label is drawn across `step` bands, always keeping the
 * first and last. The full text stays in the tick's `<title>` and the bar tooltip.
 * Measured in the dock (2026-10-31): at a ~300px chart each 4-bar band gave the label 52px and two
 * lines, so "Pages · Published" became "Pages · / Publish…". The label now gets the band less
 * 4px and three lines (host commit bd018de69).
 * @complexity O(label length · log label length) per tick (Recharts' ellipsis search).
 */
function CategoryTick({ x, y, width, index, visibleTicksCount, payload, className, textAnchor, verticalAnchor, fontSize, singleLine }: XAxisTickContentProps & { readonly fontSize: number; readonly singleLine: number | undefined }) {
  const band = Number(width) / Math.max(1, visibleTicksCount);
  const step = Math.ceil((singleLine ?? MIN_TICK_WIDTH) / band);
  const last = visibleTicksCount - 1;
  if (index !== 0 && index !== last && (index % step !== 0 || last - index < step)) return null;
  const label = String(payload.value);
  return (
    <g>
      <title>{label}</title>
      {singleLine === undefined
        ? <Text {...{ x, y, className, textAnchor, verticalAnchor }} {...CHART_AXIS_TICK} fontSize={fontSize} style={{ fontSize: `${fontSize}px` }} width={band * step - SLOT_GAP} maxLines={3}>{keepSeparatorsAttached(label)}</Text>
        : <Text {...{ x, y, className, verticalAnchor }} textAnchor={index === last ? 'end' : textAnchor} {...CHART_AXIS_TICK} fontSize={fontSize} style={{ fontSize: `${fontSize}px` }}>{label}</Text>}
    </g>
  );
}

interface CategoryXAxisProps {
  readonly categoryKey: string;
  readonly labels: readonly string[];
  readonly title: string | undefined;
  /** Width of the value axis beside the plot, in px. */
  readonly valueAxisWidth: number;
  /** Draw each label on one line and skip labels that would collide, instead of wrapping (line charts). */
  readonly singleLine?: boolean;
  /** Injected so the width can be faked without a Recharts chart context; defaults to the real hook. */
  readonly useChartWidthHook?: () => number | undefined;
}

/**
 * The category axis: sized to its labels (one line when they fit, up to three) and to its title.
 * Recharts needs the axis height up front, so the plan reads the chart's width and derives the slot.
 * Every tick reaches `CategoryTick`, which fits each label to its band. `preserveStartEnd` kept only the
 * first of five long labels in the dock (2026-10-13); a bare `interval={0}` drew a 24-month series'
 * labels on top of each other (2026-10-12).
 * @complexity O(characters) per render for the plan; Recharts owns layout.
 */
export function CategoryXAxis({ categoryKey, labels, title, valueAxisWidth, singleLine = false, useChartWidthHook = useChartWidth }: CategoryXAxisProps) {
  const chartWidth = useChartWidthHook() ?? 0;
  const band = Math.max(0, chartWidth - PLOT_MARGIN_X - valueAxisWidth) / Math.max(1, labels.length);
  const step = Math.max(1, Math.ceil(MIN_TICK_WIDTH / Math.max(1, band)));
  // One-line mode reserves the widest label (plus air) per drawn label; it never wraps or cuts one.
  const widest = Math.max(0, ...labels.map((text) => estimateTextWidth({ text, fontSize: CHART_AXIS_TICK.fontSize }))) + SLOT_GAP;
  const plan = singleLine
    ? { fontSize: CHART_AXIS_TICK.fontSize, height: planCategoryLabels({ labels: [], slot: 0 }).height }
    : planCategoryLabels({ labels: labels.map(keepSeparatorsAttached), slot: band * step - SLOT_GAP });
  return (
    <XAxis
      dataKey={categoryKey} interval={0} height={plan.height + (title ? AXIS_TITLE_SIZE : 0)} {...CHART_AXIS_PROPS}
      tick={(props: XAxisTickContentProps) => <CategoryTick {...props} fontSize={plan.fontSize} singleLine={singleLine ? widest : undefined} />}
      {...xAxisTitle({ label: title })}
    />
  );
}

/**
 * Props for the value axis: round ticks, spec-formatted labels and a width that holds the widest one
 * (plus the axis title), where it used to be a fixed 48px that clipped "2,500" or "1,000,000".
 * @complexity O(ticks x characters) time and O(ticks) space; no I/O.
 */
export function valueAxisSpec(
  { nice, format, title, columnSpec }: { readonly nice: { readonly ticks: number[]; readonly domain: [number, number] } | undefined; readonly format: ChartNumberFormat | undefined; readonly title: string | undefined; readonly columnSpec?: ChartSpec | undefined },
  _options: Record<string, never> = {},
): { readonly width: number; readonly props: object } {
  const legacy = createTickFormatter({ format: columnSpec ? undefined : format });
  const key = columnSpec ? chartValueAxisKey({ spec: columnSpec }) : undefined;
  const tickFormatter = (value: number) => key && columnSpec
    ? formatChartColumn({ spec: columnSpec, key, value }) ?? legacy(value)
    : legacy(value);
  const width = yAxisWidth({ tickTexts: (nice?.ticks ?? [0, 1000]).map(tickFormatter), hasTitle: title !== undefined });
  return { width, props: { width, tickMargin: VALUE_TICK_MARGIN, tickFormatter, ...nice, ...yAxisTitle({ label: title }) } };
}
