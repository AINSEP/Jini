---
"@jini-ai/chat": patch
"@jini-ai/daemon": patch
---

Connect `ChatPane` to a daemon in one call.

- `@jini-ai/chat/react`: `createDaemonChatPaneProps` (and `createDaemonRuntimeAccess`) supply `runtimeAccess` and `uploadAttachments`, with `overrides` and `omit`. A failed agent listing keeps the server's text, code and request ID, and a 401 or 403 does not read as offline.
- `ChatPane` warns once per mount, in development only, about control props that are missing. List the ones left out on purpose in the new `omittedControls` prop. Browser hosts pass their bundler's dev flag as `isDevMode` (for example `import.meta.env.DEV`); without it, only a page that has `process.env` can warn.
- `@jini-ai/daemon/http`: `chatPaneRoutes` returns the agent, liveness and attachment routes, each behind the required `requireAuth` hook, with the upload owner from `ownerIdFor`. Attachment lookup is not included.
