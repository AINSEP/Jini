# Recurrence

Use a timing and a timeZone, for example
`{"timing":{"kind":"weekly","weekday":1,"time":"09:00"},"timeZone":"Europe/Paris"}`.
Sunday is 0. Daily and weekdays use HH:mm, hourly takes a minute, once takes an
offset timestamp, and cron takes five numeric fields (minute, hour, day of month,
month, day of week). Lists, ranges and steps are supported. RRULE is refused.

The master start is the earliest allowed occurrence. The clock stays local across
offset changes. A nonexistent wall time is skipped and a repeated time uses the
earlier offset. Each exception refers to originalStart before any move. Request
that original time when looking up a moved occurrence. Use the occurrence scope for exception writes.
The store can restore an exception with `removeException`. Expansion defaults to at most 1,000 per series.
