---
"@jini-ai/office": patch
---

Leaving a changed note no longer loses the typing. Going back, opening another note or closing the editor saves it, and a new note is created only if something was typed. If the save fails, the Notes page says why and keeps the draft so it can be reopened, also after you have left Notes and come back. A note reopened at once is read after that save. The Notes UI takes the optional `onLeaveSave` and `guardClose` ports.
