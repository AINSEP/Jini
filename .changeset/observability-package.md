---
'@jini-ai/observability': minor
'@jini-ai/diagnostics': patch
---

New package `@jini-ai/observability`, holding everything that was in `@jini-ai/diagnostics`. `@jini-ai/diagnostics` is deprecated: every released entry still exists and forwards to the new package, so installed hosts keep working. Runtime behaviour, tool names, error codes and stored data are unchanged.

Change imports as follows.

| Old | New |
|---|---|
| `@jini-ai/diagnostics` | `@jini-ai/observability/support-bundle` |
| `@jini-ai/diagnostics/observability` | `@jini-ai/observability` |
| `@jini-ai/diagnostics/observability/<name>` | `@jini-ai/observability/<name>` |
| `@jini-ai/diagnostics/<name>` (any other) | `@jini-ai/observability/<name>` |

`@jini-ai/observability` has never been published, so publish it by hand once before the release that depends on it.
