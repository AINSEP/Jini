---
"@jini-ai/ui": minor
"@jini-ai/ui-kit": minor
---

Retire unused UI APIs under the owner-approved w2-142 audit: the About update panel, standalone A2UI renderer/watcher, modal drag guard, UI ComingSoonNotice, unused core re-export paths, mount root-id/return options, filename tail override, and public catalog-builder type names. Feature-owned APIs and the registry catalog builder remain available.

Retire the ui-kit toast queue/provider service/ToastRegion and public React conformance runner. The standalone Toast remains; conformance checks move intact into package test support. See development/cut-log/w2-142.md for the complete inventory and base-commit restore commands.
