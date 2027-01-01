# @jini-ai/computer-use

## 0.7.70

- Expose needsActionApproval for browser and desktop controls.

- Share control action classification while preserving browser and desktop approval decisions.

- Keep ordinary controls free of approval prompts when the shared classifier has no reason to ask.

## 0.7.62

- Ask for a deletion card on "Move to Trash" and "Move to Bin". Export `TRASH_BIN_NAMES`, which computer use now shares.

## 0.7.58

- Allow hosts to supply custom tool descriptions through an optional table passed to computerMcpTools(). The built-in tool names, input schemas and read-only hints still apply.

- `click` now accepts ordinary buttons, checkboxes and menu items. Ones that delete, spend money, send or publish are refused by name without ending control, and a button or menu item with such a label (or a sign-in label) no longer makes the whole window a protected screen.

## 0.7.45

- New package: desktop computer use under a person-granted, audited control session, with opt-in `/cua`, `/sqlite` and `/testing` entries. A host must pass a pattern matching its own app in `restrictedApps`. `wait_for` checks for a protected screen on every poll.
