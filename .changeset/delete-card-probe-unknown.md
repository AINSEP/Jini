---
'@jini-ai/agent-runtime': patch
'@jini-ai/daemon': patch
'@jini-ai/server': patch
---

A slow or failed CLI `--help` check no longer marks flags as missing and blocks every reply. The flags stay unknown, the next run checks again (15 s limit), and the live session is still started with the delete approval card. A run is still refused when the card can not be wired and `allowDeleteWithoutApproval` is off, and the refusal now states the real cause.
