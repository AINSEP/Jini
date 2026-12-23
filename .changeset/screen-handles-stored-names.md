---
"@jini-ai/admin": patch
"@jini-ai/devops": patch
"@jini-ai/user-management": patch
---

A stored or typed name with an underscore, a capital or a dot (an email template field, a form answer key, a provider or plugin id) no longer crashes the screen that shows it. These names now pass through `agentHandleSegment` before becoming part of an agent handle. Names that were already valid keep the same handle.
