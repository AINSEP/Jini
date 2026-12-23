---
"@jini-ai/agent-runtime": minor
---

An unanswered delete approval card is now reported as `EXPIRED` ("The approval card expired before anyone answered. Ask again.") instead of `DENIED`. Nothing is deleted.

Visible change: `DeleteApprovalError['code']` and delete outcomes can now carry `EXPIRED`. A port reports it with `expired: true` or `reason: 'expired'` on its decision.
