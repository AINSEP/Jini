---
"@jini-ai/core": minor
"@jini-ai/agent-runtime": minor
---

Agent definitions can declare `providerKeys`; OpenCode declares Google Gemini. A forwarded
`GEMINI_API_KEY` is also passed to the OpenCode child as `GOOGLE_GENERATIVE_AI_API_KEY`, which it reads.
