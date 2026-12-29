---
"@jini-ai/office": patch
---

CSV plain numbers now open as number cells, so the sheet editor no longer marks them as numbers stored as text. A value stays text when writing it back would change it, when it is an integer outside the safe range, or when it has more than 15 significant digits. CSV export no longer prefixes a plain negative number with an apostrophe.
