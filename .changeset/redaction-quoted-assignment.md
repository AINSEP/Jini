---
'@jini-ai/observability': patch
'@jini-ai/chat': patch
---

A quoted assignment such as `password="…"` is now masked in saved chat text, logs and exports. The
quotes stay and the value is hidden, with double, single or JSON-escaped quotes. A value cut off before
its closing quote is masked to the end of its line. Before, only an unquoted value was masked.
