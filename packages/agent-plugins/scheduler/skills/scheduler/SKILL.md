---
name: scheduler
description: Create reminders and schedule one-time or recurring jobs.
---

Call `scheduler_context` before resolving relative times. Use the returned current instant and workspace time zone. Send a one-time reminder's `at` as an ISO timestamp with an explicit offset appropriate for that date. Use an event ID and offset in milliseconds for reminders relative to a calendar event.

Prefer hourly, daily, weekdays, or weekly presets before using a five-field cron expression. If a requested cadence cannot be expressed, such as every two weeks or the first Monday of the month, explain the limitation. Never generate an RRULE.
