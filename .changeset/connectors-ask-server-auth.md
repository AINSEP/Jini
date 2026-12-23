---
"@jini-ai/connectors": minor
---

A pasted address or an entry that states no sign-in (`auth: "unknown"`) is now asked before it is saved: OAuth servers start sign-in, open servers connect, and anything else is a typed error (`CONNECTOR_UNREACHABLE`, `CONNECTOR_CHECK_FAILED`) with nothing saved. A saved credential-free row for the same endpoint moves to OAuth when the server now needs it. Hosts must pass `createMcpFederationInstaller` an `http` port (`OAuthHttpPorts`) and `discoverResourceMetadata` (`discoverProtectedResourceMetadata` from `@jini-ai/oauth`). A host that keeps its own connection records can pass `store` (`ConnectorStore`) instead of the hosted repo and vault ports.
