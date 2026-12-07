---
"@jini-ai/admin": patch
"@jini-ai/agent-plugins": patch
"@jini-ai/agentic": patch
"@jini-ai/canvas": patch
"@jini-ai/capability-providers": patch
"@jini-ai/chat": patch
"@jini-ai/cms": patch
"@jini-ai/commerce": patch
"@jini-ai/cookie-consent": patch
"@jini-ai/daemon": patch
"@jini-ai/db": patch
"@jini-ai/http-kit": patch
"@jini-ai/devops": patch
"@jini-ai/diagnostics": patch
"@jini-ai/file-processor": patch
"@jini-ai/integrations": patch
"@jini-ai/mcp": patch
"@jini-ai/platform": patch
"@jini-ai/plugins": patch
"@jini-ai/registry": patch
"@jini-ai/sandbox": patch
"@jini-ai/search": patch
"@jini-ai/server": patch
"@jini-ai/theming": patch
"@jini-ai/ui": patch
"@jini-ai/user-management": patch
"@jini-ai/vibecoding": patch
"@jini-ai/voice": patch
---

Install the libraries used by packaged adapters as runtime dependencies. Host-selected
frameworks, native drivers, and heavyweight adapters remain opt-in. A standalone
packed-install check verifies the static import graph in CI and before release, without workspace links.
Manifest `jini.optionalPeerEntries` lists the opt-in export paths for each peer. The separate
`jini.optionalPeers` text explains what hosts should install.
Call-time dynamic imports are outside its scope.

Document the Canvas annotation and file-format adapter installs without adding those peers to the default entries.

Use the host's Express 4 or 5 for the default HTTP Kit route helper and ship JSON Schema validation for saved requests.
Document the optional Kysely adapters and the consent browser assets.

Ship the email editor stylesheet with its JavaScript and document the UI peer for the Canvas editors.

Keep Chat UI, User Management UI kit and CMS server-side DOM processing opt-in. Retry manifest-declared optional entries with their peers installed and fail if anything else is missing.

Verify Excalidraw in a browser bundle and check Electron preloads without executing them in Node. Document the Canvas adapters and Commerce SQL peer requirements.

Document and probe the stock Canvas Excalidraw adapter with React 18, keeping React 19 support for the other Canvas entries.

Install UI’s Radix primitives as runtime dependencies so they can coexist with adapters using other Radix versions. React and React DOM remain host peers.
