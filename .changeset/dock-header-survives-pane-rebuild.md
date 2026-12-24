---
"@jini-ai/admin": patch
---

A menu opened in the assistant dock's header (settings, chat history) no longer closes by itself when
the saved chat finishes loading. The header now stays mounted while the pane under it is rebuilt.

A header button that gets focus back from the dock no longer opens its tooltip over the conversation
after a mouse click. Keyboard focus still opens it.

A scrolled chat list stays where it was when the load finishes.
