---
"@jini-ai/agent-runtime": patch
---

The delete approval card now also appears for cloud storage, container, cluster and database deletes, for `git reset --hard`, and for `git restore` when it changes files in the working tree. Dry runs and commands that delete nothing still run without a card, including `rsync --delete` with a dry-run flag.
