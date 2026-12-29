---
"@jini-ai/daemon": patch
---

The agent plugin preflight route now passes the host's optional `pinRefusal` (why a picked plugin cannot load) through in both the legacy and offer answers. The key is absent when the host gives none.
