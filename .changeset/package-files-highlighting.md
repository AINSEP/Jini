---
"@jini-ai/admin": minor
---

The package-files viewer can highlight source. Set the new optional `codeHighlighter` on the admin
kit (usually `createCodeHighlighter()` from `@jini-ai/ui/renderers`); the viewer passes it to
`components.CodeWithLines` with a `language` taken from the file name. A host whose `CodeWithLines`
forwards only some props needs to forward these two. Without a highlighter the text stays plain.
