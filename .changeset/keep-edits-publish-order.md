---
"@jini-ai/cms": patch
"@jini-ai/admin": patch
---

Publishing a page with changed HTML now stores the HTML before the page goes live. If the HTML write fails, the page stays unpublished. If only the publish step fails, the editor says which half was saved.
