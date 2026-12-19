---
"@jini-ai/integrations": minor
---

Add an optional SQLite MCP OAuth vault adapter that reads existing sealed credentials in place using the host's original table and vault identity.

Add a renewable hosted grant writer that checks lease epochs and durable legacy writer exclusion inside the host transaction.

Expose single-grant migration that uses authenticated evidence and a fenced replace.

Provide fenced refresh orchestration for authenticated v2 grants with a durable in-flight marker before provider redemption.
