---
"@jini-ai/http-kit": patch
"@jini-ai/ui": patch
"@jini-ai/cms": patch
"@jini-ai/chat": patch
"@jini-ai/server": patch
---

### Install changes

- HTTP Kit requires the host's Express 4 or 5 as a peer (`^4 || ^5`).
- UI installs its Radix primitives, parse5, clsx, tailwind-merge, and class-variance-authority. React and React DOM remain peers. Install Zod 4 only for the A2UI, interactive component, and chart entries that share schemas with the host.
- CMS installs DOMPurify and `@cfworker/json-schema`. Server-side media processing still opts into jsdom.
- Chat installs `@jini-ai/agent-runtime` for durable-run recovery. Its React and UI peers remain opt-in.
- Server no longer installs @jini-ai/chat; install it only to import `@jini-ai/server/storage/legacy/sqlite`.
