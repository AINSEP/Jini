---
'@jini-ai/office': patch
---

Slide charts accept numbers such as $1,234, 1,234.5 and 12% (12% plots as 12), and a bad cell is named by row, column and text. New approval-gated `deck.delete` with a revision check. UI-only tools now carry `metadata.callerScope: 'authenticated-frontend'`.
