---
"@jini-ai/ui": patch
---

A sortable mouse drag no longer stays on screen when its release never reaches the page: `RowMouseSensor` now cancels it when pointer capture is lost first, or on a mouse move with no button held.
