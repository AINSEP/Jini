# Workspace events

A timed event stores instants. Supply a timestamp with an explicit offset or a
local time and an IANA zone. The default duration is one hour. Floating dates
default to one day. Supply both endpoints and the allDay flag to switch forms.
All-day events do not keep a time zone: one that is supplied is checked and then
dropped, so their dates mean the same day everywhere.

Keep queries to 50 days or less. Include the time zone for accurate date boundaries.
Results are capped at 200. Narrow the range if it fills the limit.

A saved event that cannot be read is left out of a list and named in `skipped`
(the store also passes it to `onSkipped` and `report`). Reading, changing or
deleting that event is refused, and the saved row is left as it is.

Use the id and etag from the current master for writes. NOT_FOUND means the
master no longer exists. The assistant cannot undo a deletion. Deleting an event
or a series returns its new etag and the time it was deleted, which the host can
use to restore it.

For the host, both stores also offer `restore`, `purge` (removes an already
deleted event for good, by id and etag) and `importEvents`. None of these is an
assistant tool.

SQLite scopes all reads and writes by the nonblank workspaceId bound at
construction. The host may share a database across workspaces. In memory,
each instance represents one workspace.

A host that changes an event inside its own synchronous database transaction,
for example together with its own Trash entry, uses `createSqliteCalendarCore`
from `lib/sqlite-store.mjs`. It takes `db`, `workspaceId`, `nowMs` and `report`
and offers `get`, `tombstone`, `list`, `remove`, `restore` and `purge`. These
apply the same rules as the store and throw its refusal codes at the call, so a
refusal stops the transaction before its commit. They open no transaction and
publish nothing: after its commit the host publishes the change itself, with
`{ type: 'calendar.event.deleted', id, etag }` after `remove` and
`{ type: 'calendar.event.changed', id, event }` after `restore`
(`publishCalendarChange` in `lib/store.mjs` does this and reports a subscriber
failure). `purge` publishes nothing in either form.
