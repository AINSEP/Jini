---
"@jini-ai/protocol": minor
"@jini-ai/daemon": minor
---

Restore only recent and unfinished runs at start-up. A restart used to read and parse every stored
event of every run the log had ever seen, then forget the ones past the retention window. The SQLite
event logs now offer `listRunIdsToRestore({ endedBefore })`, and `rehydrate` uses it to leave those
runs unread. Nothing is deleted, and a log without the method works as before.
