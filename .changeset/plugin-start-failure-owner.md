---
"@jini-ai/plugins": patch
---

Keep provider start failures tied to the actual attachment. A caller’s earlier timeout or an invalid host clock no longer hides the eventual setup error.
