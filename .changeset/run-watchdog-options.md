---
"@jini-ai/daemon": minor
---

`lifecycle.start()` takes optional `watchdog` settings: a separate startup limit, a filter for what counts as activity, a pause while the run waits for input, an idle warning that clears on activity, and success for a run that times out after reporting its final usage. Without them the inactivity timeout behaves as before.
