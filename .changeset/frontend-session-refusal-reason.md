---
"@jini-ai/daemon": patch
---

The frontend-session owner gate now tells the host's error sink which check refused a resolved owner (no
bind token, wrong token, or wrong owner). A request with no owner is not reported. The HTTP response is
unchanged, and a refused request still never settles a waiting call. `FrontendSessionRegistry` gains an optional `sessionRefusal` diagnostic.
