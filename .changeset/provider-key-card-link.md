---
"@jini-ai/core": minor
"@jini-ai/ui": minor
"@jini-ai/integrations": patch
"@jini-ai/agent-runtime": minor
"@jini-ai/agent-plugins": patch
---

Make key cards shorter and easier to use: the "Get a key" address is a real link to the page that makes the key, repeated CLI and provider rows are gone, and an empty status line no longer leaves a gap under the buttons. Card details accept `format: 'link'`, and provider keys accept `helpKind: 'docs'` when only documentation is known.
