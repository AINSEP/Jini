---
"@jini-ai/core": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/agent-plugins": patch
---

Records that are lost are now counted and shown.

- The overview shows how many records were not saved and how many were not sent, and a new read tool,
  `observability_read_losses`, returns the first number. Hosts wire `losses` on the routes and the client.
- The loss counts also give what the store has written down over all runs (`inStore`), so a restart does not read
  as none.
- A reported error that cannot be read is counted as lost.
- Records dropped when export settings change, and writes refused after shutdown starts, are counted.
- The browser-events route keeps a batch that holds an event of an unknown kind: it skips that event and
  counts it, instead of refusing the batch.
- A log record or line too long for its size limit is cut and marked ` [cut]` instead of dropped, and
  `cutCount` on the log buffer and file sinks says how often.
- When the host's ID port fails, the error reporter mints a unique ID rather than giving every such
  failure the same one, if the host passes it a `randomHex` source. The SQLite trace store does the
  same for a row that arrives without one.
