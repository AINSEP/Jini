---
"@jini-ai/admin": patch
"@jini-ai/cms": patch
"@jini-ai/core": patch
---

The menu editor no longer builds trees deeper than the server saves: drags and "+ child" stop at the
nesting limit (5 by default, `maxDepth` on `useMenuEditor` when the server's limit differs). Menu
items can now be moved under another item, or to the top level, from the keyboard. An empty
`children` list no longer counts as a level in the menu depth check.
