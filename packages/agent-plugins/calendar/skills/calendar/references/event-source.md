# Workspace calendar source

The read-only calendar.event-source v1 lists occurrences in a half-open interval.
It returns id, title, start, end, allDay and any timeZone, location and notes.
It omits revision and storage metadata. Instances share a master id.
Read the master before proposing a change.
