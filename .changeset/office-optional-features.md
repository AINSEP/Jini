---
'@jini-ai/office': minor
'@jini-ai/agent-plugins': minor
---

Office hosts can leave out features they do not have. `StickyBoardUi.tasksAvailable: false` hides the To-do conversion, and `createStickies` no longer requires `createTask` (converting then fails with `missing-capability`). `DocumentsUi.signingAvailable: false` shows PDFs with form filling and no signing, including no signing badges or wording in the PDF list. Both default to the previous behaviour.
