---
"@jini-ai/office": minor
---

`linkedom`, `marked`, `sanitize-html` and `turndown` are now optional peers, so sheets-only and slides-only apps no longer install them. Apps that use `./docs`, `./docs/docx` or `./docs/print` must add all four (`./docs/docx` also needs `jszip`, as before).
