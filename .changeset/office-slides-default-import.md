---
'@jini-ai/office': patch
---

The Slides page's Import button and file drop now work with the controls `createDocumentsUi` supplies: they run the import, show what happened and say why a file failed. Hosts that override `useLibraryAction` or `useFileDrop` keep their own.
