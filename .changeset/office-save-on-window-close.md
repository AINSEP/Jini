---
"@jini-ai/agent-plugins": patch
"@jini-ai/office": patch
---

Closing or reloading the tab, or closing the app window, no longer loses the last Docs, Slides or Spreadsheets edits. The Office page holds the window once and saves. If the save fails, the next close goes through. The Slides editor takes an optional `guardClose` port for this.
