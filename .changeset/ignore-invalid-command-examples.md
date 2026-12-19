---
"@jini-ai/core": patch
"@jini-ai/mcp": patch
"@jini-ai/daemon": patch
"@jini-ai/agent-plugins": patch
"@jini-ai/server": patch
---

Drop invalid tool input examples from discovery and log an ignored-example diagnostic to the host. The input schema still governs calls, and a bad example never appears in `listUnavailableTools()`. Plugin admin surfaces and core domain registrations keep their tools when an example is bad, server describe routes no longer republish a dropped example, and the `@jini-ai/mcp/testing` conformance kit now asserts that a tool with a bad example stays searchable and callable.
