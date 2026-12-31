---
"@jini-ai/daemon": minor
---

Retire the unused run-context store, delegated-result correlation store and optional wiring,
timeout resolver, stdin tool continuation, serializer forwarding exports and read-only tool
formatter wrapper. Keep journal writes while removing its unused convenience read method.
Use the existing core audit contracts and value helpers, and the provider tool result type.
The remedy formatter and Claude staging options remain compatible with current CMS host consumers.
