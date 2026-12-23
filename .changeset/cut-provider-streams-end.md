---
'@jini-ai/agent-runtime': patch
---

When the connection drops part-way through an Anthropic, Google, OpenAI or Azure reply, the turn now reports the error and ends with exactly one `end` event, after the usage seen so far, instead of rejecting with no `end`. A request the caller aborted still rejects. An OpenAI-compatible stream that ends with neither a finish reason nor `[DONE]` is reported as interrupted, not complete.
