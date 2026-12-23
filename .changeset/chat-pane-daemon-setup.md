---
"@jini-ai/chat": patch
"@jini-ai/daemon": patch
---

Connect `ChatPane` to a daemon in one call.

- `@jini-ai/chat/react`: `createDaemonChatPaneProps` (and `createDaemonRuntimeAccess`) supply `runtimeAccess` and `uploadAttachments`, with `overrides` and `omit`. A failed agent listing keeps the server's text, code and request ID, and a 401 or 403 does not read as offline.
- With the new `isDevMode` prop, `ChatPane` warns once per mount about control props that are missing. Pass your bundler's dev flag, for example `import.meta.env.DEV`. List the ones left out on purpose in the new `omittedControls` prop.
- `@jini-ai/daemon/http`: `chatPaneRoutes` returns the agent, liveness and attachment routes, each behind the required `requireAuth` hook, with the upload owner from `ownerIdFor`. Attachment lookup is not included.
