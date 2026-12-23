---
'@jini-ai/core': minor
'@jini-ai/provider-plugins': patch
---

Percent series declared on different scales now share one plot scale in the ECharts and Recharts providers, so 0.5 and 50 are both drawn as 50%. New `chartPlotSpec` does the rescaling.
