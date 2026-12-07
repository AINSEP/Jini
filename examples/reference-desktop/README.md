# Jini Playground — desktop host

This is the Electron shell for the Jini Playground. It composes the real
`@jini-ai/desktop-host` Electron adapter, opens the same renderer as the Chrome host, and
labels the surface with `?shell=desktop` so parity differences remain visible.

From the repository root, `pnpm playground` starts the daemon and web renderer, opens
Chrome, and launches this shell. `pnpm playground:desktop` launches only Electron and
expects the playground web server to already be available at `http://127.0.0.1:4173`.

Agent Lab also binds a native `page.screenshot` port. Use the viewport, a visible published
handle, or a full page. Viewport and handle crops use `capturePage`. Full-page capture uses the
renderer compositor without scrolling the app. The adapter scales and caps images for the
playground transport. The same page in a plain browser does not advertise screenshots.
