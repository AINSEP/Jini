---
"@jini-ai/provider-plugins": minor
"@jini-ai/ui": minor
---

Charts (Recharts and ECharts) have fourteen series colors instead of six. The first six are unchanged.
New host tokens `--jini-chart-7` to `--jini-chart-14` have light and dark defaults. From the fifteenth
series the colors repeat with a second cue: a dash pattern, plus a marker shape on lines and points.
A host that overrides only `--jini-chart-1` to `-6` gets Jini's defaults for the new slots.
