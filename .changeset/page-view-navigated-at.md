---
'@jini-ai/ui': minor
---

`usePageTiming` and `startView` accept an optional `navigatedAt` (the navigation's `event.timeStamp`), so a page change can be timed from the click instead of from route commit.
