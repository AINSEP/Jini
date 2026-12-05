---
"@jini-ai/chat": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/server": patch
---

Add separate CI coverage profiles for the React and server chat layers and the four telemetry providers without changing the existing chat-core or payment coverage thresholds. Verify error ownership in packed server and embedded HTTP consumers before release.
