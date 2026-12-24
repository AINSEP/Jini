---
'@jini-ai/core': patch
'@jini-ai/observability': minor
---

Contact details are now masked in every log. Email addresses, phone numbers and IP addresses are hidden,
and user folders are written as `~`, in the log buffer, log files, their fields and the error reporter's
host record. `installConsoleTee` now masks by default; before, it changed nothing unless the host passed
`redact`. Ids, times, ports and version numbers stay readable.
