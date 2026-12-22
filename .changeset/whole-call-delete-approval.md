---
"@jini-ai/agent-runtime": minor
---

Delete approval has an optional whole-call mode (`DeleteBinding.wholeCall`) for tools that must delete all their paths in one operation. After one approval every path is rechecked and the original call runs once, keeping the tool's own result and error text. The approval proposal lists each original call with its paths, and the executor is told the call is already approved (`deleteApproved`).
