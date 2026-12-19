---
"@jini-ai/platform": patch
---

Publish the process supervisor as a script entry point and let bundled hosts pass its path. A sibling guard that exits before reporting readiness now emits a typed startup warning and leaves the child group running. Hosts can explicitly launch without a guard.
