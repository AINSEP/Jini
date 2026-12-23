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
