---
"@jini-ai/protocol": patch
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/observability": patch
---

A failed call's output is no longer saved or exported as its error message.

Traces keep error text only when its source marks it as an error message. A tool result carries the new
`errorMessage` field for that; without it a failed tool call keeps its class, stage, sizes, name and
times but no text. For Gemini CLI tools only the file, search and shell error types carry their message;
any other type carries only its type name. A run error whose message is a raw response body, reply text or process output is
marked `messageIsOutput`, and that text is saved only under full capture. Error messages kept below full
capture are at most 512 characters. A provider's own error message can still quote part of a prompt.
