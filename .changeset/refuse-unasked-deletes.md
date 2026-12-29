---
'@jini-ai/daemon': minor
---

A run that could delete without the person being asked is now refused with `DELETE_APPROVAL_UNAVAILABLE`. This covers every
agent that cannot hold its own deletes for a delete card, and a delete hook that does not load. Either delete setting
(`allowDeleteWithoutApproval` or `allowDeleteWithoutAsking`) lets the run go ahead. Scheduled and other unattended runs
follow neither setting.
