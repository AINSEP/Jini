---
"@jini-ai/office": minor
---

Absolutely positioned boxes on HTML slides can be moved and resized. Opt in by installing `interactjs` and passing
`interactBoxGestures` from `@jini-ai/office/slides/interact` as `boxGestures` to `SlidesPage` or `DeckEditor`.
Without the prop nothing changes. `deck.preview` takes an optional `boxes` flag, used together with `editable`.
