---
"@jini-ai/office": minor
---

Close four gaps in saving spreadsheets.

- Saving a CSV or XLSX copy refuses what reading it back would refuse: rows, columns, cells and cell or formula text past the configured limits.
- Merges, sizes and hidden rows or columns changed in the grid are saved when the file's styles were too large for the grid.
- Worksheet tab colors keep a theme or indexed color, and accept every CSS color the grid can hold.
- An edit keeps the saved result of every formula it does not reach. Before, a function or name the calculation engine does not know turned to `#NAME?` after any edit.
