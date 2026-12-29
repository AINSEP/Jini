---
"@jini-ai/chat": patch
---

The chat pane no longer asks the host for status every five seconds. It checks once a minute (every five seconds while the daemon is offline), re-reads the agent list on open and on focus, and every five minutes as a fallback.
