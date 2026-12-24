---
"@jini-ai/provider-plugins": patch
---

The Langfuse sink now sends a failed turn's or run's captured error text, masked, instead of only the short label. Where capture kept no text, the label is sent as before.
