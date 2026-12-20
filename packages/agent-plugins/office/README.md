# Office Slides

Mount the Office fragment through the existing agent-plugin page loader. The Office manifest points at the generated Slides fragment and declares the browser assets. The default stylesheet is optional.

Import the served `slides/slides.js` module and call `mountSlides({ root, invoke, onChanged, locale, ui })` with the `.jini-office-slides-root` section. Use the host's authenticated user session for `invoke(name, input)` so the editor receives full snapshots and native byte replies. Call `destroy()` when the fragment unmounts.

Use `registerSlidesTools` from `@jini-ai/office/slides/tools` with the existing executor, host session policy, storage, asset resolution, and capture ports. Agent calls retain the compact result projections. The host can supply Library file picking, an annotation canvas, a fullscreen binding, and `renderStructured` from the optional React renderer. Provide `renderDeck` as `renderStructured` to retain editable shapes and text in PowerPoint. The browser mount also accepts a host export handler that returns already rendered file bytes.

Use `@jini-ai/office/slides/styles.css` in a direct React mount, or load the fragment's declared stylesheet through the plugin page loader. Override `--jini-office-slides-cover-bg`, `--jini-office-slides-cover-ink`, `--jini-office-slides-cover-accent`, and `--jini-office-slides-dialog-scrim` at the Slides root.
