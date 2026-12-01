/**
 * @file The three capability strings common to a host's two extension mechanisms —
 * `plugin-runtime` and `site-glue` — declared exactly once.
 *
 * Both mechanisms' own manifest validators (`packages/plugins/src/host/manifest.ts`,
 * `packages/plugins/src/glue/manifest.ts`) independently need `content.read` / `content.extend` /
 * `hooks.attach`: `plugin-runtime`'s is its entire v1 capability vocabulary; `site-glue`'s is the
 * first three members of its own eight-member superset (the remaining five —
 * `tools.register`, `events.subscribe`, `admin.nav.register`, `render.contribute`,
 * `http.route.register` — are glue-only and never cross into `plugin-runtime`'s surface).
 *
 * This module exists so that overlap is a single declaration, imported by both, rather than two
 * independent by-value literals that happen to agree today and can silently drift tomorrow
 * below both features. Neither feature imports the other; both import this neutral module,
 * preserving the deliberate boundary each feature's own
 * manifest.ts documents in its own header (no plugin-runtime dependency inside site-glue, and
 * vice versa).
 *
 * Dependency-free, no I/O — a "policy constant `core/` module", kept out of `src/contracts` because the
 * frozen array is a runtime value.
 */

const CAPABILITIES = ["content.read", "content.extend", "hooks.attach"] as const;
/** The capability vocabulary `plugin-runtime` and `site-glue` declare identically. */
export type SharedExtensionCapability = (typeof CAPABILITIES)[number];

/** Frozen iterable vocabulary; hosts may extend it without mutating the shared declaration. */
export const SHARED_EXTENSION_CAPABILITIES: readonly SharedExtensionCapability[] = Object.freeze(CAPABILITIES);
