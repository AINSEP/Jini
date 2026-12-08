# Open bugs

- **Desktop L1: child exit observer argument mismatch.** `packages/sidecar/src/supervision/child-entries.ts` passed a bare callback to a host handle expecting `{ listener }`, losing crash observation and later calling an absent listener. Repaired in the round-2 working tree with object-shaped fixtures and synchronous replay; remains pending cloud red/green and consumer proof.

## Jini December 8 batch review

- **L — Reply-length default.** Fresh and inherited settings default to Normal. Change the default to Short without renaming any values or replacing an explicit workspace or operator choice. Short prompt guidance must say to use a few sentences, give one clear next step, and expand only on request.
- **M — Resolved. Member provisioning refusal misstates the permission.** `5ba977d7a` checks `user.manage` but tells the caller the operation is owner-only. Keep the existing admin-user permission check and explain the permission in plain words.
- **N — Resolved. No BYOK model fallback when discovery is unavailable.** `124ca069a` leaves fresh preset selections blank even when the host cannot discover live models. Fall back to the preset's preferred model only when discovery cannot run and keep any previously selected model.
- **O — Resolved. Canvas release note should identify the peer range.** State that only Canvas's `html2canvas-pro` peer range widens to `^1.6.1 || ^2.0.0`. Do not imply a change to the development dependency or another package.
- **P — Member provisioning command and audit follow-up.** `ownerProvisioning` has no route or tool caller and writes no audit entry today. When a command or tool is added under `user.manage`, declare its risk level and record an audit entry. Tracking only.
- **Q — Reply-length policy unavailable to standalone hosts.** ChatPane's transport does not set native runner reply length. The runner assembles the host's overlay without a reply-length input or default. The input and overlay files (`packages/daemon/src/agent-executor/contracts.ts` and `packages/daemon/src/agent-executor/launch.ts`) are on the 0.7.9 protected list. Leave the shared policy move and runner wiring open until those files can be changed.

## Jini native media and approval follow-ups

- **Q — Still blocked on recheck.** At 0.7.9 tip `4b79ffbd1`, the runner's input and overlay assembly files are still protected. No shared reply-length export or runner input has shipped.
- **R — Native video discovery and output limits.** The video helpers require the external `nice` wrapper and reject Windows. Discover FFmpeg and FFprobe directly and lower priority after spawn on a best-effort basis. Support a streamed output mode for long jobs without changing the existing bounded capture default.
- **S — AG-UI approval answer failures cannot be retried.** A failed resume consumes the relay's cached answer and claim. Release retryable failures, present a distinct reason for an expired approval, and keep concurrent clicks on one POST with no callback-route fallback for AG-UI exchanges.
- **T — Retired AG-UI approval tracking grows without a bound.** Retain only a bounded window of recent exchange results. Verify that even after many turns the window stays bounded, recent replies keep their refusal reason, and each turn still settles only once. FIXED `0924a3b5a`.
- **U — Codec test still expects the retired nice wrapper.** Nightly 48033952388 at `64dc78cc0` found a stale expectation in `packages/cms/src/media/__tests__/video-codec.test.ts`. Test the direct FFprobe launch and best-effort priority instead, keeping the HEVC and file-only protocol checks. Scan the repository for other stale expectations. FIXED `cfed791da`.
