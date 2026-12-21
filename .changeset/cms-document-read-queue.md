---
"@jini-ai/cms": patch
---

Queue document reads past the two-at-a-time limit instead of failing them; a waiting read ends as soon as its signal aborts.
