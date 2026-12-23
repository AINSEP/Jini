---
"@jini-ai/platform": minor
---

`@jini-ai/platform/installer` now installs ZIP releases as well as tar.gz, with the same limits and path checks. Encrypted entries, links, special files, ZIP64, methods other than stored and deflate, duplicate names and headers that disagree with the central directory are refused.

Also new: `runnable: false` for a release whose required file is data, `unpackedSize` for the free-disk check, `bytesNeeded` on the `disk_full` error, and `removeInstallLeftovers` to clear the folders an interrupted install or download left behind.
