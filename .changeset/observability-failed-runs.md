---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
"@jini-ai/provider-plugins": patch
---

Failed AI runs appear in the error list at default capture.

Every failed run is saved as an error with its code, status and exit code, plus its message where error
text is kept. A run whose error was reported under an incident id shares one row with that report. A
destination with less than full capture no longer receives output that a full-capture destination keeps,
and every error message it receives is at most 512 characters. Process output (stderr) is never used as a
run's error message, and the local trace file saves text marked as output only as a label below full
capture.

Known limits: a run that fails before its process starts keeps only a general cause, and can show as two
rows (a fix is planned for the next release). A host that calls `reportError` for a run failure without
putting that error ID on the run's error event also gets two rows.
