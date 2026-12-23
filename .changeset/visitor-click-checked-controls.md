---
"@jini-ai/agentic": patch
---

A visitor `page.click` now refuses checkboxes, radios and switches, including through their labels, and names `page.set_checked`, which asks for confirmation. Drivers without a publication are unchanged.
