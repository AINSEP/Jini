---
'@jini-ai/provider-plugins': patch
---

The Recharts provider now draws a `null` cell on a bar or line chart as a gap instead of refusing the
whole chart. Pie charts still need a number in every row. A refused cell's row and column are named in
the `UnsupportedChartSpecError` message, which now carries the code `UNSUPPORTED_CHART_SPEC`.
