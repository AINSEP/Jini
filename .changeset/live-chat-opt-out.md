---
'@jini-ai/daemon': minor
---

`liveChat: false` on a run says it is not a live chat, so it never counts as a principal. A second principal no longer cuts off turns that are still running: Always on turns off at once, and each process stops after its turn.
