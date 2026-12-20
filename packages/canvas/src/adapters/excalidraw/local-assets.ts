declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

// Excalidraw appends its fallback even when the host supplies a local path.
const cdnFallback = /,\s*url\(["']?https:\/\/esm\.sh\/@excalidraw\/[^)]*\)(?:\s*format\([^)]*\))?/gu;

function configureLocalExcalidrawAssets() {
  // SSR and test DOMs may not provide either browser global.
  if (typeof window === 'undefined') return;
  window.EXCALIDRAW_ASSET_PATH ??= new URL('./excalidraw/', document.baseURI).href;
  const NativeFontFace = window.FontFace;
  if (typeof NativeFontFace !== 'function') return;
  window.FontFace = class extends NativeFontFace {
    constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
      // Preserve binary fonts and other libraries' remote sources.
      super(family, typeof source === 'string' ? source.replace(cdnFallback, '') : source, descriptors);
    }
  };
}

configureLocalExcalidrawAssets();
export {};
