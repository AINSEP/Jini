# Bug batch A

## Action needed

- Hosts that publish visitor page tools should review any custom capabilities. An unlisted ID now fails closed even when the handle is published. Navigation and element discovery still work without a target.
- Clients that handle tool lookup errors should recognize `TOOL_OUT_OF_SCOPE` (HTTP 404) for known tools omitted from the current chat. Show the supplied reason when present. Run-scoped lookups use `UNKNOWN_TOOL` for unknown IDs. Explicit policy denials remain opaque.
- Hosts should communicate their actual confirmation policy when needed. CMS tool descriptions no longer promise a prompt. This does not change authorization, undo, or confirmation behavior.
- For filtered releases, include distributions bundling a selected workspace package and include `plugin-catalog` when its pins change. For example, selecting `core` requires `provider-plugins`. Run `pnpm exec tsx scripts/publish-pending.ts --check-selection --only <names>` before building.
- Automatic site discovery notes now fit within 600 UTF-8 bytes. The note may omit rows. Hosts should use the catalog for a complete list. Omitted plugins remain loadable under the same permissions.

## Fixes and regression checks

1. Visitor publication requires explicit eligibility. Reads need a published handle. Click, fill, clear, and select retain their reviewed action classes.
2. Bundled initialization warnings include a redacted cause and the reporter's incident reference. Without a reporter, boot mints a reference for the log only. An injected reporter already recorded one incident in the reproduction.
3. CMS descriptions state the effect of the operation. Moving a post or page to Trash remains reversible.
4. Scoped discovery and execution distinguish known but unavailable tools from unknown IDs without exposing a hidden schema.
5. Release selection checks manifest integrity paths and bundled license metadata before packing or publishing. The checked-in catalog reflects the 0.7.17 provider release.
6. Permanent deletion after cancellation **did not reproduce**. Single and batch tests abort during final authorization through the daemon exchange and verify zero writes.
7. The screenshot server leak **did not reproduce**. Each opened server closes once, including when site-path resolution fails.
8. Rejection of a documented ask-choice input **did not reproduce**. Use a string `question` with `options`, or the supported legacy title and select fields. An object nested under `question` is unsupported and rejected before writes. Lost schema properties **did not reproduce**. No-input tools accept `{}`, while parameterized commands retain their fields. A 50-plugin test reproduced an oversized discovery note with unredacted metadata. Discovery now redacts before measuring whole rows.
