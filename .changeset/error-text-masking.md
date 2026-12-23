---
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

Add `redactErrorText` to `@jini-ai/core/redaction`: one masking step for error text saved on this computer. It hides
secrets, email addresses, phone numbers and the user folder in paths. A 10 or 13 digit epoch time starting with 1 is
no longer masked as a phone or card number by any redaction function.

User folders under `/System/Volumes/Data`, `/Volumes/<disk>`, `/var/home` and `/export/home` are hidden
without `homeDir`, and a one-segment `homeDir` such as `/root` no longer matches in the middle of a path.

The SQLite trace store now applies it to stored error messages and stacks, and takes an optional `homeDir`.
