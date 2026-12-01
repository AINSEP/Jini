# `@jini-ai/capability-providers`

The `/comments` entry supplies `createCommentsProviderRegistry` for site-scoped provider
resolution and selection. Hosts inject the selection store and resolve their own adapters.
Contract types live in `@jini-ai/core/contracts/site/comments-providers`.

Registration copies and freezes metadata, validates identities and refuses duplicates.
Metadata-only catalogue entries remain listable but cannot execute. Resolution checks the
adapter kind; selection requires readiness and persists through compare-and-set.

The registry is headless and universal. Hosts own routes, authentication, consent, rendering,
moderation and accessible interaction. Apache-2.0; see the repository `NOTICE`.

The unused root ports/tokens, visitor-auth, unsafe-reference and adapter subpaths were retired
under audit w2-043. The removal inventory and restoration commands are in
[the cut log](../../development/cut-log/w2-043.md).
