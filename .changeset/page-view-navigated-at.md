---
'@jini-ai/ui': minor
---

`usePageTiming` and `startView` accept an optional `navigatedAt` (the navigation's `event.timeStamp`), so a page change can be timed from the click instead of from route commit. A new `navigatedAt` also starts a new view when the route pattern is unchanged (`/items/1` to `/items/2`); without it, that move is not timed separately.
