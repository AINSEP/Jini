---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

`approvalToolHandler` takes two opt-in options, also as `HumanConfirmSpec` fields. `timed` gives a
run-bound card the normal idle and maximum lifetimes, keeping its run lease, receipts, abort and revoke.
`keepHostCopy` keeps the host's card title and description when the assistant supplies its own, on single
and batched cards. Both are off by default.
