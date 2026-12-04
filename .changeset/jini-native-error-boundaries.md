---
"@jini-ai/desktop-host": patch
"@jini-ai/mcp": patch
"@jini-ai/platform": patch
"@jini-ai/sidecar": patch
---

Add incident references and failure containment for desktop window recovery, native commands, update notices, IPC, render capture, sidecar supervision, and executable fatal exits. Renderer and sidecar callers receive safe failure copy while retaining their existing success payloads and refusal behavior.
