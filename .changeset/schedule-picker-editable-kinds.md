---
'@jini-ai/ui': patch
'@jini-ai/admin': patch
---

The schedule picker no longer offers a Once or Cron tab to a picker hook that has no setter for it, and a routine binding without `allowOnceAndCron` hands on none. A saved once or cron schedule is still named on the trigger.
