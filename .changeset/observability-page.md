---
"@jini-ai/diagnostics": minor
"@jini-ai/core": minor
---

Add the observability page. `@jini-ai/diagnostics/observability/client` reads the module's routes with the host's own `fetch`, and `@jini-ai/diagnostics/observability/react` (React as an optional peer, with `observability/react/styles.css`) shows the AI and errors tabs. The host can keep the open tab, pass its own parts, add panels and set ranges and locale. The core page contract gains `activeTab`, `onTabChange`, `locale`, column descriptions, sort and cell marks for the table part, and `split` for a tab with a second row.
