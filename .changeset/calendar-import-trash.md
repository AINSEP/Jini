---
'@jini-ai/agent-plugins': patch
---

Calendar stores can now import saved events and empty a Trash. `importEvents` keeps each event's id, etag, updated time and deleted state, can be run again safely, never overwrites a saved event and reports what it refused. `purge` removes an already deleted event for good. Deleting an event returns its etag and deletion time, from the delete tool as well, and the `calendar.event.deleted` change carries the etag. The in-memory store now keeps deleted events, so it supports `restore`, `purge` and `importEvents` like the SQLite store.
