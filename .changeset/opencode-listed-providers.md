---
"@jini-ai/agent-runtime": patch
"@jini-ai/core": patch
---

OpenCode's `configuredProviders` now includes providers that are absent from its settings files but
appear in its live model list, such as one set up by an environment variable. They carry
`source: 'cli'`. `ConfiguredModelProvider.source` is now `'config-file' | 'cli'`.
