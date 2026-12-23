---
"@jini-ai/office": patch
---

Deck tools can now check Library references: give `SlideAssets` an `authorize(reference, kind, caller)` method and it is asked before `deck.create`, `deck.add_slide`, `deck.update_slide` or `deck.set_style` puts a new image or spreadsheet into a deck for a caller other than the person. The check must be synchronous. `SlideAssets.chart` also receives the caller.
