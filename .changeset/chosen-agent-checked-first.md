---
"@jini-ai/agent-runtime": patch
---

Check the chosen agent before every other agent. `detectAgents` and `detectAgentsStream` accept `preferredAgentIds`, a launch gives its own agent the same priority, time spent waiting for a turn no longer counts against a probe's timeout, and a run no longer waits for a model catalog scan that another caller started when the CLI's own disk list can answer.
