---
"@jini-ai/http-kit": minor
"@jini-ai/core": minor
"@jini-ai/daemon": patch
---

Add an opt-in loopback Node HTTP listener with bounded headers and concurrent work, graceful shutdown, strict dispatcher metadata checks, and per-route body limits. Expose reusable health probes, origin and trace helpers, raw request tracking, safe response streaming, and bounded counter storage. Core exposes the shared exact-origin parser, and the daemon retains its existing probe exports.
