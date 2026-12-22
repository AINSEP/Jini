---
"@jini-ai/chat": minor
"@jini-ai/admin": patch
---

New opt-in stylesheet `@jini-ai/chat/react/styles/conversation-list.css` styles the conversation list and title. The admin dock stylesheet now imports it and looks the same. A host importing the admin `dock.css` now needs `@jini-ai/chat` installed (and a bundler that resolves package `@import`s).
