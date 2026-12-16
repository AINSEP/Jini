---
"@jini-ai/daemon": patch
---

The run log keeps the first 1 MiB of an agent's stderr, then one notice, then the last 16 KiB when the process exits, with the count of bytes left out. The byte journal still keeps every byte. ACP and pi-rpc stdout get the same line framing and media projection as structured stdout.
