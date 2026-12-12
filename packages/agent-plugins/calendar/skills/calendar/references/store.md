# Workspace events

A timed event stores instants. Supply a timestamp with an explicit offset or a
local time and an IANA zone. The default duration is one hour. Floating dates
default to one day. Supply both endpoints and the allDay flag to switch forms.

Keep queries to 50 days or less. Include the time zone for accurate date boundaries.
Results are capped at 200. Narrow the range if it fills the limit.

Use the id and etag from the current master for writes. NOT_FOUND means the
master no longer exists. A deletion is permanent.

SQLite scopes all reads and writes by the nonblank workspaceId bound at
construction. The host may share a database across workspaces. In memory,
each instance represents one workspace.
