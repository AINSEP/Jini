---
"@jini-ai/ui": minor
"@jini-ai/core": minor
"@jini-ai/daemon": patch
---

Edit `once` and `cron` routines in the schedule picker: the value type now covers the full routine schedule, with a Once mode (date-time input read in the picker's timezone) and a Cron mode (expression input with validation and a next-three-runs preview), so a once/cron value round-trips unchanged instead of being reopened as daily.
