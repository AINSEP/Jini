---
'@jini-ai/core': patch
---

A private key that is cut off before its END line is masked again when each line starts with a line
number, as file views and searches print it. This covers a tab, an arrow, a bar, a colon or a dash
after the number, in whole text, in streams and line by line.
