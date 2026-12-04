---
"@jini-ai/daemon": patch
---

Report unexpected tool failures at settlement, preserve their references through nested calls and tool RPC, and report failed interruption recovery separately.

Keep completed frontend actions intact if releasing the request binding fails. Limit denial responses to their status and keep unavailable references from being trusted as recorded incidents.
