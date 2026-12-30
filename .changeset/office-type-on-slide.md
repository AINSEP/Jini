---
"@jini-ai/office": minor
---

Type directly on a slide in the Slides editor. Click a title or body text on a structured layout or a designed HTML slide, type, then save or discard as before. Beyond what any save already normalizes, only the typed words change in the slide's source; headers, footers, tokens and images stay read-only, and typed text that looks like a token or Library reference stays as text. In browsers that cannot take typing inside the preview frame (WebKit), an input opens over the clicked text.

`deck.preview` takes an optional `editable` flag, and `SlideDocuments` receives it as an optional fourth argument. Upgrade the server and the Slides UI together: an older server rejects the flag. A host that wraps the function returned by `createSlideDocuments` must forward the fourth argument, or HTML slides stay read-only. The editable frame is sandboxed with `allow-same-origin` only and never runs scripts.
