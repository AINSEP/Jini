---
"@jini-ai/ui-kit": patch
---

`IconButton`'s `onPress` is the shared `ActionPort` again (called as `onPress({})`), so ui-kit's `IconButton` once more fills `@jini-ai/admin`'s `AdminKit` slot without a type error. 0.7.31 had changed it to a React click handler. Code that needs the click event now passes the new optional `onClick` prop. When both are given, `onPress({})` runs first, then `onClick(event)`. Neither runs while the button is disabled or pending. The `title` tooltip prop stays.
