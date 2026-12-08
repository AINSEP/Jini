# Open bugs

- **Desktop L1: child exit observer argument mismatch.** `packages/sidecar/src/supervision/child-entries.ts` passed a bare callback to a host handle expecting `{ listener }`, losing crash observation and later calling an absent listener. Repaired in the round-2 working tree with object-shaped fixtures and synchronous replay; remains pending cloud red/green and consumer proof.

## Jini 0.7.9 review of `26d59bb5c..4b79ffbd1`

- **15. Nightly frozen install.** Run 48012819216 reported `ERR_PNPM_OUTDATED_LOCKFILE` after the UI Radix range change. Regenerate the lockfile and verify a frozen install before the remaining fixes.
- **1. Fenced outbox digest.** SQL stores the caller's digest rather than deriving it from the event. Preserve the stored-event replay comparison.
- **2. Host-bound scope.** History, charts, media folders, and downloads can use model-supplied scope. Bind every tool to the scope from its execution context.
- **3. Download type and name checks.** Image wildcards admit SVG. Names can start with a dot or use an extension that disagrees with the sniffed MIME type.
- **4. Exclusive copy fallback.** Atomic publication via hard link has no exclusive-create fallback on filesystems that refuse or cannot perform the link.
- **5. Published email styles.** Verify that the email editor's already declared stylesheet is physically copied to `dist` for packaging.
- **6. Page batch cancellation.** An aborted batch can swallow cancellation and return a partial result. The missing executor message also exposes implementation jargon.
- **7. Argument errors.** Folder and download validation messages do not consistently identify the field or allowed values.
- **8. Trimmed history IDs.** A trimmed receipt can be recorded again. Receipt ordering and the trimming limit need explicit regression coverage.
- **9. History entry point.** The command history registrations live in a UI tools entry rather than a server-reachable entry.
- **10. Sidebar nesting contract.** Grandchildren and children of unlisted parents are omitted. Document and test the one-level contract.
- **11. Folder restore precondition.** Restoring a folder does not first establish that it is in Trash.
- **12. Download allowlist regression.** Add explicit ZIP and JSON refusal coverage when the destination does not name either MIME type.
- **13. ACP release note.** Hosts without `coldStartContext` now receive `load_session_unsupported` when an agent cannot load, where they formerly received a fresh session and a warning.
- **14. Download collision names.** Adding a suffix to a long file name can cross the 200-character limit. Trim the base, retaining the suffix and extension.

- **Q — Resolved. Reply-length policy unavailable to standalone hosts.** The shared Core policy is used by native Claude and Codex when a host supplies its chat overlay.
- **16. Bound retired history receipts.** Trimming checkpoints or discarding redo adds identities indefinitely. Keep only a history-limit-sized window of retired step IDs and document that the host store must persist it for restart deduplication.
- **17. Write distinct reply-length guidance.** Short must answer in a few sentences, expand only when asked, and end with one clear next step. Normal is balanced, and Detailed gives a full explanation. Test the shared text for all three options.
- **18. Agentic build imports UI source outside its root.** Nightly run 48033947477 at `a84807fa9` fails with TS6059 in `saved-charts.test.ts`, followed by TS2307 in consumers of `@jini-ai/agentic/dom`. Keep the cross-package test out of Agentic's production compilation and verify Agentic, Admin, and Chat builds and type checks.
- **19. CMS provenance record omits folder membership.** Nightly run 48053407190 at `cd388ce17` fails with TS2741 in `packages/cms/src/media/site/publish-content.ts`. Resolve the provenance record's `folderId` contract without a cast, then run the full workspace build and TypeScript checks.
- **20. Nightly test regressions.** Run 48066835002 at `f47d86e32` reports nine failures since `a58840ccf`. Reproduce and fix them without weakening checks.
  1. The AINSEP Browser skill payload no longer matches its pinned catalog digest.
  2. The kernel runtime's Codex launch adds reply-length guidance to host-only flags.
  3. The Codex session-resume fixture now exits with code 1 instead of completing with its session reference.
  4. The model-discovery policy import graph now reaches the reply-length module.
  5. Workspace layer checks flag the CMS download client's Platform import and the Admin typography token names.
  6. AdminShell no longer uses the expected heading font token.
  7. Two media library controller tests fail when newer reads supersede earlier ones.
  8. The Canvas packed-workspace setup exceeds its 120-second deadline. Synchronous offline packing also stalls Vitest worker updates during long archive runs.

- **21 (H1). Await offline package fixtures.** Some package tests still treat `pack()` as synchronous after `2f4e520d7`, so consumers and cleanup can race archive creation.
- **21 (M1). Limit reply-length guidance to native chat overlays.** Only Claude and Codex runs with an explicit host `systemPromptOverlay` should receive that guidance. Prompt augmenters, non-native runners, and bare launches should keep their existing instructions and flags.
- **21 (M2). Use the shared reply-length settings.** CMS still duplicates the reply-length choices and default instead of deriving both from the shared Core contract.

## Jini December 8 batch review

- **L — Resolved. Reply-length default.** New and inherited settings use Short, explicit workspace and operator choices are preserved, and Short asks for a few sentences, expansion only on request, and one clear next step.
- **M — Resolved. Member provisioning refusal misstates the permission.** `5ba977d7a` checks `user.manage` but tells the caller the operation is owner-only. Keep the existing admin-user permission check and explain the permission in plain words.
- **N — Resolved. No BYOK model fallback when discovery is unavailable.** `124ca069a` leaves fresh preset selections blank even when the host cannot discover live models. Fall back to the preset's preferred model only when discovery cannot run and keep any previously selected model.
- **O — Resolved. Canvas release note should identify the peer range.** State that only Canvas's `html2canvas-pro` peer range widens to `^1.6.1 || ^2.0.0`. Do not imply a change to the development dependency or another package.
- **P — Member provisioning command and audit follow-up.** `ownerProvisioning` has no route or tool caller and writes no audit entry today. When a command or tool is added under `user.manage`, declare its risk level and record an audit entry. Tracking only.

## Jini native media and approval follow-ups

- **Q — Resolved on recheck.** The shared policy and explicit native chat overlay support are present on the 0.7.9 branch.
- **R — Native video discovery and output limits.** The video helpers require the external `nice` wrapper and reject Windows. Discover FFmpeg and FFprobe directly and lower priority after spawn on a best-effort basis. Support a streamed output mode for long jobs without changing the existing bounded capture default.
- **S — AG-UI approval answer failures cannot be retried.** A failed resume consumes the relay's cached answer and claim. Release retryable failures, present a distinct reason for an expired approval, and keep concurrent clicks on one POST with no callback-route fallback for AG-UI exchanges.
- **T — Retired AG-UI approval tracking grows without a bound.** Retain only a bounded window of recent exchange results. Verify that even after many turns the window stays bounded, recent replies keep their refusal reason, and each turn still settles only once. FIXED `0924a3b5a`.
- **U — Codec test still expects the retired nice wrapper.** Nightly 48033952388 at `64dc78cc0` found a stale expectation in `packages/cms/src/media/__tests__/video-codec.test.ts`. Test the direct FFprobe launch and best-effort priority instead, keeping the HEVC and file-only protocol checks. Scan the repository for other stale expectations. FIXED `cfed791da`.
