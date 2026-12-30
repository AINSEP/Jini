---
"@jini-ai/agentic": patch
"@jini-ai/core": patch
---

Skills installed from GitHub can be checked for updates and updated. `checkSkillUpdate` reports the folder's newest commit, the changes file by file with a text diff, and whether the installed copy was edited; `applySkillUpdate` replaces the copy only with the checked commit and puts it back if anything fails. `SkillFilesystemPort` gains an optional `readdir`, which updating needs.
