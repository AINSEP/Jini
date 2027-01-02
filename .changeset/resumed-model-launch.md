---
"@jini-ai/daemon": patch
---

Keep a resumed session on its saved model. In CLI parity mode, `resumedModelId` now reaches the CLI when `resumedModelWasDefault` is set too. With an explicit `reasoning`, a saved model that the CLI no longer lists is kept instead of refused.
