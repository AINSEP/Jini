---
"@jini-ai/ui": patch
---

`SortableGroups` waits for a promise returned by `onOrderChange` before announcing the move, and announces a failed save if it rejects. Two translation keys are new: `Could not save the move of {name}.` and `Could not save the order reset.`
