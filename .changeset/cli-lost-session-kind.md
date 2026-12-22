---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Report a lost Claude, Codex or OpenCode CLI session as `details.kind: 'resume_failed'` on the run error, the kind ACP agents already use. Agent definitions can classify it with `isLostSessionError`.
