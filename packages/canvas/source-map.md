# Canvas source map

- `src/adapters/excalidraw/index.ts` binds the sketch editor and board to Excalidraw.
- `src/adapters/excalidraw/local-assets.ts` sets the browser asset base and removes Excalidraw's CDN FontFace fallback.
- `src/adapters/excalidraw/fonts.ts` is the Node build entry for copying font assets from the host's installed peer.
