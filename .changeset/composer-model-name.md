---
"@jini-ai/chat": patch
---

The composer's model button no longer cuts the model name at 16 characters. It uses the room the bar has (up to the width of the model list) and is shortened only when it does not fit. A routing prefix written inside a display name is left out of the button, so the model itself comes first. The tooltip and accessible label keep the full name. `shortModelLabel` now returns the whole short name.
