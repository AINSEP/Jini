---
"@jini-ai/provider-plugins": minor
---

The SQLite trace now reports a launch that ended unexpectedly as a crash. At the next start that records a launch, each earlier launch of the same app and scenario with no clean stop and no running process gets one crash with reason `ended_unexpectedly`, unless it already saved a crash for its own process role. `onCrashImported` is told about it, so an app that sends crashes outside sends this one too. A new `processRole` option on the openers (`launch.role` on the factories) names the role. Launches recorded by earlier versions are not reported.

An app that exits without calling `dispose` will now get a crash record for that launch, including a development server that is restarted by killing it.
