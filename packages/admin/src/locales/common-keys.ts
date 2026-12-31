export const COMMON_EXTRA_KEYS = [
  "Publish Content", "Sends your posts, pages and media to the live site. Deploy ships code; publish ships content.", "Anything edited on the live site is skipped unless you tick Overwrite on live.", "Publish to", "Choose a site…", "Publishing to", "Publish every item that can be published", "Item", "What happens", "to publish", "unchanged", "skipped", "Broken image reference", "⚠ Image unavailable", "Replace", "Remove", "Loading widget…", "Broken widget reference", "⚠ Widget unavailable", "Change", "Insert widget",
  // Widget node's Style action (2026-09-23, W2: mirrors the media node's per-instance cssClass/
  // htmlAttributes editing) — appended at the end so every existing positional index above is
  // untouched.
  "Style",
  // S9 (2026-09-24): the Publish Content dialog's "Overwrite on live" checkbox column, its
  // aggregate warning/mismatch/unavailable notices, and the per-row "<label> moves to <Trash>"
  // tooltip. Appended at the end, same rule as above.
  "Overwrite on live",
  "Overwrite every item that can replace something on live",
  "moves to",
  "Ticked items will replace what's on the live site, and stay recoverable in its Trash or history.",
  "changed while you were deciding. Check the list again.",
  // The host keeps one more entry here: its "older version can't overwrite these yet" notice names the
  // product, so it stays in the host's own dictionary. Its slot is dropped from every value row below in
  // the same position, so the remaining keys and values stay aligned.
  // R6 (2026-09-24, plan-publish-repoint-menus-2026-09-24.md §2.7): the "Overwrite on live" row
  // tooltip naming the live menus a retired page still feeds, and the done banner's repointed-link
  // count. Appended at the end, same rule as every block above.
  "Menu links follow:",
  "Menu links updated:",
  // 2026-09-26: the done banner's post-publish safety-check lead-in. Appended at the end, same rule.
  "Published, but these won't show correctly on the live site:",
  // 2026-09-26: the status pill of a publish row that trashes the item on live.
  "Will trash on live",
  // 2026-10-04: `lib/version-conflict.ts`'s `VERSION_CONFLICT_MESSAGE` — the lost-compare-and-set
  // copy menus and entries show. Appended at the end, same rule.
  "Someone else changed this while you were editing. Your changes were not saved. Copy anything you want to keep, then reload to see their version.",
  // Append the host-supplied form-recipient notice so existing positional translations stay aligned.
  "Form notification recipients stay local on each site; copying a form does not copy them.",
] as const;
