---
"@jini-ai/desktop-host": minor
---

Retire unused desktop protocol proxying, HTML export, path resolution, file logging, Electron test-fixture exports and assembled sidecar/render members. Desktop hosts now assemble lock, window and local directory ports; native URL capture remains independently available.

Accept only native updater event/install calls with a Clock and parameter-two overrides. Remove the unused combined bounds-restoration helper and fix spelling/visible-overlap thresholds at their existing defaults. Preserve the updater lifecycle state API for current consumers.

The detailed removal inventory and restoration commands are in development/cut-log/w2-108.md. Untested locally by owner instruction; CI validation and declaration-signature baseline refresh are pending.
