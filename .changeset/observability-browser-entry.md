---
"@jini-ai/observability": minor
"@jini-ai/ui": patch
---

Add `@jini-ai/observability/browser`: `recordPage` records page load, views, long tasks, window errors
and, once per page view, first and largest content paint, first byte, interaction delay and layout
shift. `createBrowserObservabilityPort` now has `record` for that paint signal. `createPageTimings` in
`@jini-ai/ui` is deprecated in favour of the new entry and still works.
