---
"@jini-ai/core": patch
"@jini-ai/ui": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/agent-plugins": patch
---

Chart specs take `format.precision` (and `axes.*.format.precision`), the most fraction digits a chart
label shows. With `notation` set too, a donut's centre total reads like its legend and tooltip. The
data table still shows exact values.
