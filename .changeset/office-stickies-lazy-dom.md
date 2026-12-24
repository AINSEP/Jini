---
'@jini-ai/office': patch
---

`@jini-ai/office/stickies/react` can now be imported before a DOM exists. `mountStickies` loads `react-dom/client` on its first call, so the board or pinned window appears one tick after the call. The returned unmount function works as before.
