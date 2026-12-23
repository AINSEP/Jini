---
"@jini-ai/ui": patch
---

CommandPalette is now usable with a screen reader and has a stylesheet. The dialog and result list
are named (new optional `label` prop, translated "Command palette" by default), the search input is a
`combobox` whose `aria-activedescendant` follows the arrow keys, and the "no matches" message is a
status outside the list. New optional stylesheet `@jini-ai/ui/styles/command-palette.css`. Host tests
that find the search input by the `textbox` role need `combobox`.
