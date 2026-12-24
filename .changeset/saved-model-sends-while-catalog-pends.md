---
"@jini-ai/chat": patch
---

Send no longer waits for the model catalog when a model was already saved or picked: the chat pane
sends that model and effort as they are, and writes nothing back until the list settles. If the list
does not load, the pane says so and offers Retry while Send keeps working. Without a saved or picked
model, Send waits as before.
