# Jini overnight bug batch — December 7, 2026

Branch `codex/jini-bugs-1207` was created from `origin/main` at `26d59bb5c`. The Nightly used for comparison was [47826012388](https://github.com/AINSEP/Jini/actions/runs/47826012388) at `ee3a95133`.

| Item | Status | SHA and result |
| --- | --- | --- |
| A — Nightly failures | Already fixed | All eight targeted test files passed on the current main baseline. See the individual classifications below. |
| B — Space hold and IME | Already fixed, documented | `880e7b22e` already cancels an armed hold on composition start. `4498969d7` documents why an existing whitespace-only draft cannot arm a hold. No behavior changed in this batch. All 38 targeted voice tests passed. |
| C — parse5 | Skipped | `f6b60d8f8` removed the changes from `9fd2fa41d` when `pnpm-lock.yaml` became protected. Platform and Diagnostics both passed their targeted parser suites and builds with parse5 8.0.0 and 8.1.1. The published ranges are unchanged on the final branch. |
| C — html2canvas-pro | Fixed | `9b39eedae`, narrowed to the published peer range by `f6b60d8f8`. Canvas accepts 1.x or 2.x without a lockfile change. Both 2.0.0 and 2.6.6 built and produced the expected PNG dimensions and pixels in Chromium. All 9 targeted capture tests passed on the existing 1.x resolution. |
| C — Excalidraw / Radix Tabs | Fixed | `aa876aa19` documents the host override for React 19. A strict npm peer-resolution probe failed with the pinned Tabs 1.0.2 and passed with the scoped override to 1.1.13. |
| D — Commerce release line | Fixed | `a90c4685d` changes only Commerce from `0.7.3-next.3` to `0.7.8`. The existing `@jini-ai/*` Changesets fixed group already includes it. |
| E — Desktop browser rule | Fixed | `b91135dda` documents the system default browser rule in the desktop navigation and MCP browser bridge docs. |
| F — GitHub Pages safe publishing | Fixed | `4273be825` adds the opt-in existing-branch and fast-forward-only options. A missing branch causes no writes. Non-fast-forward 422s get the requested message. Default behavior stays unchanged. All 62 tests in the targeted file passed. |
| G — Owner-created active members | Fixed | `5ba977d7a` adds a server-side `createMember` option gated by `user.manage` in the target workspace. It stores the owner-set password hash, leaves inbox verification unset, sends no mail, and does not create a member session. All 22 targeted tests and the package TypeScript check passed. |
| H — BYOK live model prefill | Fixed | `124ca069a` prefills an empty field from the first live response for the current provider, endpoint and key. It preserves an existing or newly picked model and ignores late responses from a previous endpoint. All 152 targeted tests and the package TypeScript check passed. |
| I — Fenced outbox cancellation | Skipped | `f6b60d8f8` removed the contract clarification from `fbee83a9d` when `packages/infra/src/events/outbox/ports.ts` became protected. The existing control API already handles this. `cancel` and `cancelWhere` invalidate the claim and move leased or dispatching rows to suppressed uncertainty. Confirmed no-effect can then seal them as cancelled. Six targeted conformance cases passed. |
| J — Command search synonyms | Skipped | No fix SHA. At `26d59bb5c`, `search_commands` appears only in a display test fixture and `@jini-ai/agentic` has no corresponding catalog. The separate MCP `search_tools` catalog already supports keyword hints. The batch did not add a new command catalog. |
| K — Document readers | Already fixed | At `26d59bb5c`, no tracked docs or playbooks direct users to `@jini-ai/file-reader`. The file-processor README lists `./read/pdf`, `./read/docx` and `./read/xlsx` in `7f6798a05`. |

## A — Nightly classification

| Checks | Classification and upstream fix |
| --- | --- |
| Forms package boundary (2) | Stale tests. `ab4139098` checks the independent Forms root and its separate CMS entry. |
| Coupling isolation (3) | Real coupling regressions. `2e60ba6cd` narrows the Platform command and process closure to the command leaf. `fb5027b26` narrows model discovery to the startup-timing leaf. The tests still assert exact closures. |
| Extract-S3 F5 em-dash (1) | Stale snapshot. `d53725742` checks the original bytes for surviving peer messages and documents why removed entries are no longer expected. |
| Optional-peer contract (1) | Stale contract expectation after the dependency audit. `dff2c061f` and `26d59bb5c` align the tests with required runtime libraries and explicit opt-ins. |
| Adapter reporter ClientFacingError status (1) | Stale test wiring. `042f49992` makes the reporter and test use the same Core error class. |
| UI integration exports (1) | Stale expected export list. `ed3f91bc7` recognizes the universal sortable entry. |
| MCP search authorization (2) | Stale test fixtures. `7982d599d` supplies a valid search response and `81de4a021` checks header names case-insensitively. |
| Theme palette and font literals (1) | Real styling regression. `32cc56c3c` replaces embedded sortable fallback colors with system colors. |

## 0.7.9 conflict check

The protected comparison was taken before editing at `6f640dd58` (84 paths). The low-fixes branch advanced to `0649a0118` (130 paths), adding the lockfile and outbox contract to the protected set. Those paths were restored to the batch base in `f6b60d8f8`, without rewriting pushed history. At the final check, the low-fixes branch was at `4b79ffbd1` (143 paths). The batch diff overlaps none of the protected sets, and a trial merge against that tip reported no conflicts.

Only targeted tests were run. No packages were published, `changeset version` was not run, and Commerce was the only package version changed.

## Follow-ups to copy into open-bugs at merge

- **T — Retired AG-UI approval tracking grows without a bound.** Retain only a bounded window of recent exchange results. Verify that even after many turns the window stays bounded, recent replies keep their refusal reason, and each turn still settles only once.
- **U — Codec test still expects the retired nice wrapper.** Nightly 48033952388 at `64dc78cc0` found a stale expectation in `packages/cms/src/media/__tests__/video-codec.test.ts`. Test the direct FFprobe launch and best-effort priority instead, keeping the HEVC and file-only protocol checks. Scan the repository for other stale expectations.
