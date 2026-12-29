---
"@jini-ai/office": minor
---

Changing a slide's Layout no longer loses what the other layout held: switching back restores it for as long as the editor is open. Undo now works before Save, taking back unsaved changes one place at a time. `DeckEditorApi` gains `changeLayout`, for hosts that draw their own layout control.
