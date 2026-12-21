---
"@jini-ai/chat": patch
"@jini-ai/protocol": patch
---

The chat shows the daemon's slow-run notice as a status that clears when output resumes or the run ends. A host that registers its own `slow_running` renderer keeps it. The notice no longer splits a sentence or resets the activity line.
