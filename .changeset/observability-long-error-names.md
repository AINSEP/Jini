---
'@jini-ai/core': patch
'@jini-ai/observability': patch
---

Long error names made of words, such as `ConditionalCheckFailedException`, are now sent as they are
instead of becoming `Error`; runs shaped like keys or hashes are still left out. An exported error's
group id is computed from the thrown type, code and operation, so errors whose names may not be sent
stay in separate groups.
