---
"@jini-ai/daemon": patch
---

The delete approval check now looks at shell and file-write access as well as personal MCP, so a full-access run that has no way to show a delete approval card is refused when any of them is on, unless the user has waived the card.
