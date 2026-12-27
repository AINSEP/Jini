---
name: charts-echarts
version: 0.1.0
last_updated: 2026-11-02
description: Use when the user asks for a chart, graph or plot of data (comparisons, trends, shares of a whole, stacked totals, correlations, funnels, heatmaps, bar and line together) and the ECharts chart provider is enabled. Covers finding the chart components, the data each takes, several series in one chart, axis names and number formats, and what falls back to a table.
---

# Skill: Charts with ECharts

The ECharts provider draws charts the host shows in chat or on a canvas. You never write chart
code. You pick a chart component from the host's component catalog and hand it data as props.

## Find the components first

1. Call `search_components` with `"chart"` (or the shape you need, such as "stacked bar of revenue
   and cost by month" or "scatter of height against weight").
2. Call `describe_component` on the one or two ids that fit, to read the exact props schema.
3. Render through the host's UI-rendering tool (the one that takes a component tree). Put the chart
   inside a layout component if the tool needs a root.

The catalog is the source of truth: where it differs from the ids and schemas below, follow it.

## Which kind

| Question the chart answers | Kind |
|---|---|
| How do categories compare (posts by status, sales by region)? | `bar` |
| How do parts add up per category (revenue split by product, per month)? | `stacked-bar` |
| How did a value change over time (sign-ups per month)? | `line` |
| How did a volume change over time, filled to the axis? | `area` |
| What share of a whole does each part take (pages vs posts)? | `pie` or `donut` |
| Do two measures move together (price against rating)? | `scatter` |
| How many remain at each step (visit, sign-up, purchase)? | `funnel` |
| Where are the high and low spots across two groupings (day by hour)? | `heatmap` |
| Two measures of different size or unit per category (revenue and margin)? | `combo` |

ECharts draws `bar`, `line`, `area`, `pie`, `donut`, `scatter`, `stacked-bar`, `funnel`, `heatmap` and `combo` only.

## The components and their data

**One series, simplest props** (`bar`, `line` and `pie` keep the shared single-series shapes):

- `plugin.echarts.bar-chart`, `plugin.echarts.line-chart`:
  `{ data: [rows], categoryKey, valueKey, valueLabel?, color? }`.
- `plugin.echarts.pie-chart`: `{ data: [{ name, value }], color? }`. One row per slice.

**Every other kind, and any chart with several series: `{ spec }`**

`plugin.echarts.area-chart`, `.donut-chart`, `.scatter-chart`, `.stacked-bar-chart`,
`.funnel-chart`, `.heatmap-chart` and `.combo-chart` take `{ spec }` with that `spec.kind`. `chart.spec` takes the same `{ spec }` for any kind:

```json
{ "spec": {
  "kind": "stacked-bar",
  "categoryKey": "month",
  "series": [{ "key": "revenue", "label": "Revenue" }, { "key": "cost", "label": "Cost" }],
  "data": [{ "month": "Jan", "revenue": 120, "cost": 80 }, { "month": "Feb", "revenue": 150, "cost": null }],
  "title": "Revenue and cost by month",
  "axes": { "y": { "label": "USD", "format": { "notation": "compact" } } },
  "provider": "plugin.echarts"
} }
```

- Every row carries the category and a number (or `null` for a gap) for every series key.
- Series keys are unique. There is at least one row and one series.
- `spec.provider: "plugin.echarts"` asks for ECharts when several chart providers are enabled.
- `axes.x.label` / `axes.y.label` name the axes; `axes.y2` is the right axis of a `combo`.
  `format` (or `axes.x.format` / `axes.y.format` / `axes.y2.format`, which win) takes `{ locale?, notation?, precision?, style? }`, with `notation` `"standard"` or `"compact"` (1.5K)
  and `precision` the most fraction digits a label shows, a whole number from 0 to 20. When a donut's
  total and its slices must agree, set both `notation` and `precision`. `style: "percent"` shows a
  fraction such as `0.0312` as 3.12% (up to two decimals): supply the fraction.

## Kind rules

- `pie` and `donut`: exactly **one** series of numbers that are zero or more, with a total above
  zero. `categoryKey` names the slices. No gaps.
- `scatter`: `categoryKey` is the numeric **x** of every point; each series is a **y**. Points with
  a `null` y are left out.
- `bar`, `stacked-bar`, `line`, `area`: any number of series; `null` leaves a gap.
- `funnel`: the **first** series only, one slice per category, drawn in row order. Values are zero
  or more with a total above zero. Send the steps in order.
- `heatmap`: `categoryKey` values run across, each series is one row of cells, and every series key
  is a numeric column in every row (`null` leaves a cell empty), e.g. `[{ "day": "Mon", "am": 3 }]`.
- `combo`: two or more series. The **first** is bars on the left axis; the second is a line on the
  right axis, and any further series are also lines on that right axis, so give them its unit.

## What falls back

ECharts draws a spec only when the kind is one of its ten, there is a `categoryKey`, at least
one row and series, every value is a finite number or `null` (at least one is a number), the kind
rules above hold and any `locale` is a valid language tag. Anything else goes to another enabled
provider that accepts it, or shows as a table. Nothing is lost, but tell the user when you know
the result will be a table.

## Making it read well

- Aggregate first. Send the counts or totals to plot, not raw records.
- Bars: about 12 categories or fewer. Sort by value unless the order means something (months,
  stages). In narrow spaces some category labels are skipped; the tooltip keeps every value.
- Stacked bars: 2 to 5 series, in a fixed order the user would read top to bottom.
- Lines and areas: time in order, oldest first; up to about 5 series.
- Pies and donuts: 6 slices or fewer, values that add up to a meaningful whole. Merge the small
  ones into "Other". Use a bar chart when the user needs to compare similar values.
- Counts get whole-number ticks automatically. Leave `color` out unless asked: the theme colours it.
- Give a short title that states what is shown, and a description when the chart makes a point
  the title doesn't. Keep labels short and human: "Published", not `post_status_published`.

## Never

- Never paste ECharts, SVG or HTML chart code into the chat, a page or a file to draw a chart.
  The provider owns the drawing; your job is the data and the component choice.
- Never invent data. If you can't get the numbers, say so and ask.
- Never claim a chart rendered when the host reported a refusal. Read the error, fix the props
  (usually a missing key or a string where a number belongs), and try once more.

## When charts are off

If every chart entry `search_components` returns reports provider `core.table`, the data will show
as a table; say so, and tell the user an administrator can turn the ECharts chart provider on.
