---
"@jini-ai/chat": minor
"@jini-ai/admin": patch
---

New opt-in stylesheet `@jini-ai/chat/react/styles/conversation-list.css` styles the conversation list and title. The admin `dock.css` no longer repeats those rules: a host that loads it must now also import `@jini-ai/chat/react/styles/conversation-list.css`, before `dock.css`, to keep the same look.
