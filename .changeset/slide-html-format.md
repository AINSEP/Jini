---
"@jini-ai/core": minor
"@jini-ai/office": patch
"@jini-ai/admin": patch
---

The slide, header and footer HTML boxes show their markup indented, one element per line. Opening a slide does not change its saved HTML.

`prettifyHtml` moved to `@jini-ai/core/text`. It now also indents SVG shapes and keeps an empty element on one line. `@jini-ai/admin/pages/lib/prettify-html` still exports it.
