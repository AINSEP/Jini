---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/agent-harness": patch
---

Tool schemas sent to a model provider now always have a plain object root, so a tool with `oneOf`, `anyOf`, `allOf`, `enum`, `const` or `not` at the top level no longer fails the whole request. New `@jini-ai/core/provider-tool-schema`.
