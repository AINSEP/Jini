---
'@jini-ai/daemon': minor
---

`liveChat: false` on a run says it is not a live chat, so it never counts as a principal. A second principal no longer cuts off turns that are still running: Always on turns off at once, and each process stops after its turn.
A `createHost` turn that has a session id but no conversation now uses the host's principal, so it no longer turns Always on off.
