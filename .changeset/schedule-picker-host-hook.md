---
'@jini-ai/ui': patch
---

`RecurringSchedulePicker` accepts a hook without `close`, `setOnceAt` or `setCronExpression`, which is what it already supported at run time. It can now be passed to a screen whose hook type leaves them out without a cast.
