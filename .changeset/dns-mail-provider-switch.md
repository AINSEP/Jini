---
"@jini-ai/devops": patch
---

DNS mail requirements no longer keep the previous mail provider's records after a provider change. Records added from the mail provider are now marked when saved; requirements you supplied yourself are kept. Entries saved by an earlier version carry no mark and are not removed automatically.
