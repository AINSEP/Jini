# Changelog

## 0.7.44

- Slide charts accept numbers such as $1,234, 1,234.5 and 12% (12% plots as 12), and a bad cell is named by row, column and text. New approval-gated `deck.delete` with a revision check. UI-only tools now carry `metadata.callerScope: 'authenticated-frontend'`.

## 0.7.43

- Add injected, workspace-scoped SQLite storage for Slides and revision-checked deck deletion with optional host approval in the editor.
- Apply the shared reload guard to the lazy slide export adapter.
