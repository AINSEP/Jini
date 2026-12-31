---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

Opening an AI run now lists its failed tool calls with the tool name, the recorded input and the error
message, and a table row no longer offers to open when there would be nothing to show. A trace read
gives a failed call's input as it was recorded and masked; custom tables can show the same detail
through the optional `rowDetail` property.
