---
"@jini-ai/agent-plugins": minor
---

Changing or deleting a calendar event now needs its current title and start (`currentTitle`, `currentStart`), and is refused when they do not match. Changing a repeating remote event also needs `scope`.
