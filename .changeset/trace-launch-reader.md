---
'@jini-ai/provider-plugins': minor
'@jini-ai/core': minor
---

New `readTraceLaunches` reader (and `readLaunches` on the timings reader) lists process starts and
which ones ended unexpectedly. The timing, slowest-trace and example reads accept `appVersion` and
`arch` filters.
