# MCP tool grants after save and refetch

The reported checkbox reset did not reproduce on the settings screen. The tested checkout was
`197763c763a93b4fc2ef431fb6489f68b735296c`. Its MCP settings code matches `origin/main` at
`c7dd78fa45113b0c6001f59e944808a49128789d`.

## Round trip

The temporary jsdom test `keeps both tool grants after saving and refetching the server roster`
passed with the existing implementation. It rendered `ExternalMcpSettingsPanel` with admin's
`ExternalMcpToolsModal` and `ExternalMcpToolPicker`, the UI source list, and the real
`useExternalMcp` controller. A fake persistence port returned fresh server objects. The probe
advertised one write-capable tool named `revise`.

1. Open the saved connection with empty grant lists. Check `revise` and `Allow changes`, then save.
2. Verify that the server version advances from 7 to 8 and both arrays contain exactly `revise`.
   Both checkboxes stayed checked after the save response, a list reload, and a fresh mount.
3. Clear both checkboxes and save. The version advanced to 9, both arrays were empty, and
   both checkboxes stayed clear after another reload.

## Field mapping

The update path merges the sparse patch with `mergeSourceUpdate`. The write body carries
`allowedToolNames` and `writeAllowedToolNames` as comma-separated strings.
The test used the server's `parseAllowedToolNames`, `parseWriteAllowedToolNames`, and
`readExternalMcpToolGrants` from `packages/mcp/src/federation/hosted/access.ts`.
The response carries two top-level string arrays with the same names.

`toItem` in `packages/mcp/src/react/external-mcp/hooks/external-mcp-form.rules.ts` joins each
array with a comma and space. Admin's `seedToolPickerRows` parses those fields and matches
each tool's `remoteName` to populate `enabled` and `mayWrite`. Neither field was missing or
renamed in this path. A consumer-specific response or adapter could differ. A redacted
save response and subsequent list entry for the same server and version would allow that comparison.
