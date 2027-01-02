---
"@jini-ai/admin": patch
---

Leaving the Cookie Consent screen now saves an edit that was still waiting. A failed save is shown, through the optional `onLeaveSaveFailed` prop or the browser's own notice, and the unsaved-changes guard covers edits that are not saved. Publishing no longer forgets a newer draft saved in the meantime.
