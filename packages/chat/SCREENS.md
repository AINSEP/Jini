# Reply screens

Skip the optional entry and its peers for plain chat. To use Open UI, set
`OPENUI_TELEMETRY_DISABLED=1` **before installation**, including in CI and
during upgrades. Keep it set for builds and runtime. Install the matching peers
with `pnpm add @openuidev/react-ui@0.20.6 @openuidev/react-components@0.0.8 @openuidev/react-lang@1.3.1`.

The published lang-core 1.3.1 postinstall script sends installation data unless
`OPENUI_TELEMETRY_DISABLED` or `DO_NOT_TRACK` is set to 1. Leave lang-core out
of the pnpm build allowlist as this workspace does. Runtime reporting is
opt-in. Leave `OPENUI_RUNTIME_TELEMETRY_ENABLED` unset.

Import only `openUI` from `@jini-ai/chat/react/openui`. The lazy entry sets
`globalThis[Symbol.for("openui.devtools.autoMount")] = true` before react-lang
evaluates. If the host imports Open UI elsewhere, set this flag in the browser
bootstrap **before** those imports. The development bootstrap in react-lang
1.3.1 checks it before loading devtools 0.3.2, whose mount function imports a
browser script from jsDelivr. Recheck both sources when upgrading.

Import `@jini-ai/chat/react/styles/screens.css` once in the host. It loads the
library's styles and sizes the video players. Without it the screens draw as
bare browser controls and pictures overflow. It needs a bundler that resolves
package names in CSS imports. YouTube also needs a web origin as referrer: a
page opened from a file shows error 153 instead of the player.

Create a registry with `createScreenRegistry({ entries: [openUI] })` once.
Supply it to `ChatPane.screens` only while enabled, along with the host's
colorScheme, theme tokens, image resolver and openLink handler. Return null
for any image the host does not admit. Use Open UI color token names such as
background and foreground. Add `screenRunInstructions({ enabled, registry })`
to the current run only. The first entry is current. Retain earlier versions
after it for replay. Store the complete reply verbatim.

````text
```screen openui@1
root = Stack([ask])
ask = Button("Continue", @ToAssistant("Continue"))
```
````

For incremental consumers pass each delta to `streamScreenFences` and feed
its checkpoint into the next call. Send done on the last call. Keep the
checkpoint with the cursor for tail-only recovery. Source offsets count
UTF-16 code units. A slot is local to one reply.

The Stack library prompt with bindings measured 31,941 characters before
removing redundant descriptions and 25,172 after, retaining all 82 signatures.
A minified esbuild 0.28.1 browser ESM build with splitting and external React
and React DOM produced a 1,669,665-byte engine chunk (430,537 bytes gzip).
All emitted JS including on-demand icon and language chunks totaled 4,853,711 bytes.

Use Image("Description", "https://example.org/photo.jpg") or a host media
path such as /media/photo.jpg. The optional resolveImage callback applies
to pictures and video files. It can narrow sources or map library references
to HTTPS, root-relative URLs or blob URLs. Return null to decline.
Use Video("/media/movie.mp4") for a file or YouTube(url, title) for a
watch, shorts or youtu.be link. Playback requires user interaction.

Set JiniChatProvider.screens once above the main chat and dock. Nested chat
providers inherit it. A direct ChatPane.screens value still works for a
single pane. Use the same enabled preference for screenRunInstructions
in the transport that starts each turn.

Use createScreenPreference from @jini-ai/chat/core with a storage port
that reads a boolean or undefined and writes a boolean. An unset preference
defaults to off. Pass defaultEnabled: true for a host that starts enabled.
The reference daemon keeps the value in its data directory.

For replay outside chat, import SavedScreen from @jini-ai/chat/react.
Pass id, version, the saved source without fences, and screens containing
the usual registry, host and openLink plus an async send(message) handler.
The optional removeAction is a host-rendered control. The host decides
what removal does and when to unmount the screen.

For a custom transcript, wrap message rows in `ReplyProvider` from
`@jini-ai/chat/react`. Pass the same async `send` handler as for typed
messages. Pass `screens` directly or use `screens={undefined}` to inherit
the surrounding chat provider's settings.
