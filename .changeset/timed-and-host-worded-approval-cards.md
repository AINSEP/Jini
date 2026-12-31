---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

`approvalToolHandler` takes an opt-in `timed` option, also a `HumanConfirmSpec` field. It gives a
run-bound card the normal idle and maximum lifetimes, keeping its run lease, receipts, abort and revoke.
It is off by default.
