---
'@jini-ai/core': patch
'@jini-ai/ui': patch
'@jini-ai/provider-plugins': patch
---

The ECharts chart provider draws three more kinds: `funnel`, `heatmap` and `combo` (bars with lines on a second axis, named through `axes.y2`). `chart.spec` refuses data these kinds cannot draw with a specific reason, and other providers leave them to the data table.
