---
"@jini-ai/cms": patch
"@jini-ai/devops": patch
"@jini-ai/core": patch
---

Tool descriptions for `media_convert_video`, `publish_content_publish` and `source_control_execute_commit` no longer say the call waits for approval. The host decides that, so the text is now true with or without an approval card. `@jini-ai/core` documents what each `approval.confirmation` value means for hosts.
