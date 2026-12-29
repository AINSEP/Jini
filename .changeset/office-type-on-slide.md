---
"@jini-ai/office": minor
---

Type directly on a slide in the Slides editor. Click a title or body text on a structured layout or a designed HTML slide, type, then save or discard as before; only the typed words change in the slide's source, and headers, footers, tokens and images stay read-only.

`deck.preview` takes an optional `editable` flag, and `SlideDocuments` receives it as an optional fourth argument. Upgrade the server and the Slides UI together: an older server rejects the flag. A host that wraps the function returned by `createSlideDocuments` must forward the fourth argument, or HTML slides stay read-only. The editable frame is sandboxed with `allow-same-origin` only and never runs scripts.
