---
'@jini-ai/admin': minor
'@jini-ai/cms': minor
---

The Observability screen is now split by kind of work: Overview, Pages, Server requests, Database, AI,
Outside services, Background jobs, and Errors and crashes. The timing tabs appear when the host passes
`readSpeed`; they show count, failures, percentiles and the slowest run, each example can be opened into its
steps, and time window, app version and chip filters apply across tabs. Errors and crashes lists how each
launch ended. New server routes serve these reads.

Hosts: `readSpeed` is a `TracePort`. A Clear button appears only when it has `clearTrace`; the clear route
needs `system.write` and `clearTimings`. Use `hiddenTabs` to leave tabs out and `extraTabs` to add your own
at any position. Queries now sits under Database, tool gaps under AI, recent errors under Errors and crashes,
and the providers note under Overview; old `?tab=` links still open the right tab.
