---
"@jini-ai/provider-plugins": patch
---

Fix SQLite trace retention freezing the process once the trace file passed its size limit. Old rows are now found through new time indexes (added to existing trace files the first time they are opened), outside the write transaction, in short passes that back off, so other processes sharing the file are no longer locked out for seconds at a time.
