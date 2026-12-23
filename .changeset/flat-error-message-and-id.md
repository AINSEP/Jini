---
'@jini-ai/admin': patch
'@jini-ai/chat': patch
---

A refusal sent as a flat `{ code, message }` body now shows the server's message, and its error id is printed with it in the embedded chat and in confirmation dialogs. `@jini-ai/admin` depends on `@jini-ai/protocol` to read these bodies.
