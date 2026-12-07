---
"@jini-ai/admin": patch
"@jini-ai/agent-plugins": patch
"@jini-ai/agentic": patch
"@jini-ai/canvas": patch
"@jini-ai/capability-providers": patch
"@jini-ai/chat": patch
"@jini-ai/cms": patch
"@jini-ai/cookie-consent": patch
"@jini-ai/http-kit": patch
"@jini-ai/devops": patch
"@jini-ai/diagnostics": patch
"@jini-ai/file-processor": patch
"@jini-ai/integrations": patch
"@jini-ai/platform": patch
"@jini-ai/plugins": patch
"@jini-ai/server": patch
"@jini-ai/ui": patch
"@jini-ai/user-management": patch
"@jini-ai/vibecoding": patch
---

Install the libraries used by packaged adapters as runtime dependencies. Host-selected
frameworks, native drivers, and heavyweight adapters remain opt-in. A standalone
packed-install CI check now verifies published runtime imports without workspace links.

Document the Canvas annotation and file-format adapter installs without adding those peers to the default entries.

Ship Express for the default HTTP Kit route helper and JSON Schema validation for saved requests.
Document the optional Kysely adapters and the consent browser assets.

Ship the email editor stylesheet with its JavaScript and document the UI peer for the Canvas editors.
