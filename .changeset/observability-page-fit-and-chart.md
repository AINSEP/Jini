---
"@jini-ai/observability": minor
"@jini-ai/core": minor
---

Make the observability page easier to read. A table too wide for its place moves its least important columns into the opened row instead of scrolling sideways; table columns carry that order as `dropOrder`. Times are shown in seconds once the largest figure reaches 10 s, and large figures drop the decimal. Without the host's own `Chart`, a line chart is drawn as plain SVG in the theme's colours, with the figures in a closed list.

When the tabs and the filters do not fit on one row, the filters move to their own row above the tabs.
