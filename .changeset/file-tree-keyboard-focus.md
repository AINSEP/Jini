---
"@jini-ai/ui": patch
---

`useFileTree`: an arrow key no longer leaves keyboard focus on the old row when the list had just refreshed. A pending focus move is dropped if its row disappears, and focus is not pulled back into the tree once it has moved elsewhere.
