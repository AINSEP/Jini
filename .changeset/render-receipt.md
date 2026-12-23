---
'@jini-ai/protocol': minor
'@jini-ai/ui': minor
'@jini-ai/chat': minor
'@jini-ai/agentic': minor
'@jini-ai/daemon': patch
---

A rendered visual is reported as drawn only when the renderer says so. Silence is no longer success.

- The one-shot render tool now returns `renderStatus`: `drawn` or `table` (both `rendered: true`), `failed` (`rendered: false`), or `unconfirmed` as `{ delivered: true, renderStatus: 'unconfirmed' }` with no `rendered` field. The `confirmation` field is gone.
- A surface asks for a receipt with `surfaceProperties.renderReceipt`; `A2uiSurfaceCard` answers with the reserved action `jini.surfaceMounted`. Surface content may not use that name.

What hosts must change:

- Branch on `renderStatus` instead of `!rendered`, which is also true for `unconfirmed`.
- Bind `ChartDrawReportContext.Provider` (`@jini-ai/ui/charts/react`) as `surfaces.interactiveUi.DrawReportProvider` for `@jini-ai/chat`. Without it, a surface with registry components such as charts stays `unconfirmed`, because the card cannot tell a drawn chart from its data table.
- Deliver the `jini.surfaceMounted` action to the actions route. Never turn it into a chat message.
- A custom surface renderer stays `unconfirmed` until it sends the receipt (`buildRenderReceiptMessage`).
