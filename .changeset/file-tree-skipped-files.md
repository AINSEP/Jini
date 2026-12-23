---
'@jini-ai/vibecoding': minor
---

A file-tree project no longer fails as a whole when one file has a name it cannot write back (for
example one containing `:`). That file is left on disk, kept out of revisions, and returned by the
new `FileTreeProject.listSkippedFiles()`. Hosts that export a project should show the list and refuse
only when their application source imports a skipped file.
