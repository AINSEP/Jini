---
"@jini-ai/devops": patch
---

`capabilities.json` no longer stores the word-rarity score of each blocking phrase, which depended on
every row and made any two changes to exports conflict. `loadCapabilities()` computes it and returns the
same entries as before. A reader of the raw JSON file no longer finds `guardPhrases`; use
`loadCapabilities()`.
