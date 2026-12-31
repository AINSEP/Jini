---
"@jini-ai/core": patch
"@jini-ai/db": patch
"@jini-ai/server": patch
"@jini-ai/admin": patch
"@jini-ai/cms": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
---

Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page.

Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads.

Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.
