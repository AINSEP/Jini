---
"@jini-ai/mcp": patch
---

Fix the 0.7.20 regression that replaced a command's `unavailableReason` with the generic "This command is unavailable for this caller." text. Admitted callers again get the specific reason, for example "connect X first", from `describe_tool` and as the refusal text from `execute_delegated_tool` and `execute_readonly_delegated_tool`. The command still never runs, a stale search hit still cannot restore a revoked command, and callers that `admit` rejects still get the generic refusal.
