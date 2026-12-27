---
"@jini-ai/cms": patch
---

`fs_write_files` no longer caps a batch at 50 files, 2 MiB per file or 10 MiB per call. Hosts can set
`writeLimits`. Every batch still needs its approval card.
