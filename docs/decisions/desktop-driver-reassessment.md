# Desktop driver reassessment

Status: proposed, pending peer review and native conformance.

The shared computer-use package already owns the driver port, grants, session
policy, audit, and computer tools. The Cua driver is an optional Node entry point
for macOS and Windows. Keep that entry point as the default. Evaluate a second
driver in the same package so hosts can choose a provider without changing tool
schemas or grant semantics.

## Source comparison

Reviewed the MIT-licensed Freefall source at
[58036f2](https://github.com/walidboulanouar/freefall/commit/58036f2a533be71d8ed27b0179b8b2abb2c1945e)
against the last available upstream revision before December 21,
[67d3757](https://github.com/walidboulanouar/freefall/commit/67d3757). The earlier
comparison document was unavailable for this review.

| Area | Current shared driver | Candidate native clients |
| --- | --- | --- |
| Platforms | Pinned Cua releases for macOS and Windows | Apple silicon macOS, with Windows and Linux previews. Wayland capture depends on the compositor portal. |
| Execution boundary | The host calls an explicit, window-scoped method and gets one result | The v1 WebSocket connects a client and a planner. Commands travel from brain to client, and results travel back. Native capture, input, and accessibility sit underneath the client protocol. |
| Ownership | The package grants named apps, checks freshness and protected surfaces, and records each action | Private mode binds an app instance by PID and start time. Background has a narrower input surface than Drive. App inventory and arbitrary per-window operations still need a port-level mapping. |
| Changes since the baseline | Existing driver remains the reference implementation | New confirmation handling, covered-app accessibility reads, more Windows target and focus checks, Wayland improvements, and explicit stop controls. |
| Distribution | Existing installer and conformance suite | Current installers are unsigned or ad-hoc signed. Upstream validates the protocol across Swift, Rust, and Python. Native behavior still needs verification. |

The upstream additions make the native clients worth testing. The v1 contract
still leaves a gap between a client/planner session and a driver call. Check
whether the native clients can use a narrow local controller that supplies
only the observations and actions required by the driver. Upstream protocol
directions and compatibility rules are documented in the
[protocol reference](https://github.com/walidboulanouar/freefall/blob/58036f2a533be71d8ed27b0179b8b2abb2c1945e/protocol/README.md).

## Proposed driver boundary

- Add an optional `@jini-ai/computer-use/freefall` entry only after the native
  clients pass the driver conformance suite. Make provider selection a host
  setting that defaults to Cua. Advertise only operations proven by the chosen
  client on the current platform.
- Try a pinned local controller using the existing v1 protocol first. It would
  correlate actions with client acknowledgements and fresh observations for
  the granted window. If window identity, inventory, or targeted input cannot
  be expressed and verified, ask upstream for an explicit driver interface.
- Require the shared service to authorize every call before touching the
  controller. Keep app and window binding, single-action execution, revocation,
  visible approval cards, and audit in the shared service. Only the host can
  authorize a confirmation. A denied or unverified action ends the attempt.
- Evaluate local transcription, ingestion, and interruption handling through
  the voice package. The driver carries desktop observations and actions only.

Before changing the default provider, run fixtures with a fake client and
then verify capture and input on real desktops. Cover focus changes, window
replacement, revoked sessions, protected fields, approval cancellation, and
disconnect after acknowledgement. Review the adapter interface, packaged
client licensing, and release verification before implementing it.
