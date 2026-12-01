---
"@jini-ai/user-management": minor
---

Retire the unused legacy admin React entry, controller factories and auth descriptor, plus the admin HTTP-adapter, memory-adapter and conformance subpaths. Remove unused standalone route-input and host-port type exports. Live `react` screens and `admin-http` routes retain their behavior; owner raw routes and user/access error handling share internal helpers. The passkey binder now registers its six routes directly.

See `development/cut-log/w2-163.md` for the removed names, consumer checks and restore commands. Untested locally; CI pending.
