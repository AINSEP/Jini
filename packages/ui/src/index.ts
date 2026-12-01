/**
 * @module @jini-ai/ui — product-neutral UI primitives and feature surfaces.
 *
 * Presentation and ownership:
 * - ListDetailPanel is presentational: hosts supply data, selection, renderers,
 *   loading slots and visual styling. Transport ports would have no behavior to
 *   abstract. Product analytics, filtering and actions stay with the host.
 * - Browser history has a real, SSR-safe storage default. Bridge registration
 *   defaults to a no-op because only a host can define its external bridge.
 *   Navigation-stack configuration is local state, so it needs no port wirer.
 *   Outside-click/Escape subscriptions belong to the shared browser hooks.
 * - Asset-tree root listings intentionally include nested files alongside
 *   drill-down folders; non-root listings contain only the current directory.
 *   This asymmetry is part of the existing tree contract, not an accidental
 *   omission of root filtering.
 * - Memory is a settings/data-management surface, not chat. Connector catalog
 *   reconciliation and connector types belong to features/connectors; memory
 *   adds only its own pending-authorization and single-item conveniences.
 * - FileDropzone owns native browse/drop/paste interactions and their display
 *   variants. Directory walking and file-transfer logic live in utils/file-transfer
 *   so dropzones and asset trees share one implementation.
 *
 * Rendering contracts:
 * - sandboxed-document and srcdoc/build have distinct builder and bridge
 *   contracts. The canonical splice helpers come from srcdoc/build and can fall
 *   back to DOMParser; the StringOnly aliases preserve html-utils' prepend/append
 *   fallback. Choosing one fallback for both would change public behavior.
 *
 * The HTML editor uses the dedicated @jini-ai/ui/html-editor entry so
 * ordinary root imports do not load its editor dependencies. See packages/ui/README.md for package scope.
 */
export * from './features/i18n/index.js';
export * from './features/admin-widgets/index.js';
export * from './features/panel-kit/index.js';
export * from './features/connectors/index.js';
export * from './features/browser-chrome/index.js';
export * from './features/asset-grid/index.js';
export * from './features/asset-tree-browser/index.js';
export * from './features/viewer-shell/index.js';
export * from './features/html-viewer/index.js';
export * from './features/tabbed-dialog/index.js';
export * from './features/settings/dialog/index.js';
export * from './features/appearance/index.js';
export * from './features/notifications/index.js';
export * from './features/language/index.js';
export * from './features/instructions/index.js';
export * from './features/privacy/index.js';
export * from './features/integrations/index.js';
export * from './features/execution/index.js';
export * from './features/about/index.js';
export * from './features/media-providers/index.js';
export * from './features/list-detail-panel/index.js';
export * from './features/schedule-picker/index.js';
export * from './features/mention-autocomplete/index.js';
export * from './features/memory/index.js';
export * from './features/source-config-list/index.js';
export * from './features/external-mcp/index.js';
export * from './features/iframe-pool/index.js';
export * from './features/command-palette/index.js';
export * from './features/file-dropzone/index.js';
export * from './features/folder-path-drop/index.js';
export * from './utils/index.js';
export * from './utils/timezone.js';
export * from './utils/zip.js';
export * from './utils/sse.js';
export * from './utils/copy-to-clipboard.js';
export * from './utils/appearance.js';
export * from './utils/dom-subscriptions.js';
export * from './utils/auto-open-file.js';
export * from './utils/localized-url.js';
export * from './utils/markdown-scroll-sync.js';
export * from './utils/polygon-selection.js';
export * from './utils/scroll-tabs-with-wheel.js';
export * from './utils/color-math.js';
export * from './utils/design-md.js';
export { useAgentHandle, type AgentControlProps } from './react/hooks/useAgentHandle.js';
export * from './react/hooks/useInView.js';
export * from './react/hooks/useCoalescedCallback.js';
export * from './react/hooks/useStableHandler.js';
export * from './react/hooks/useDebouncedValue.js';
export * from './react/hooks/useResizableSplitPane.js';
export * from './react/hooks/useBrandFonts.js';
export * from './react/hooks/usePersistedDisclosure.js';

export * from './browser/useModalWindowDragGuard.js';

export * from './browser/index.js';

// Named (not `export *`): Icon.tsx also exports `ICON_RENDERERS`, a test
// seam for asserting the name -> renderer lookup table directly. It must
// not reach this published package's public surface.
export { Icon, type IconName } from './react/components/Icon.js';
export { IconFrame, type IconFrameProps } from './react/components/IconFrame.js';
export * from './react/components/RemixIcon.js';
export { SecretInput, SecretTextarea, type SecretInputProps, type SecretTextareaProps } from './react/components/SecretInput.js';
export * from './react/components/AgentIcon.js';
export * from './react/components/Toast.js';
export * from './react/components/Loading.js';
export * from './react/components/TooltipLayer.js';
export * from './react/components/CustomSelect.js';
export * from './react/components/WorkingDirPicker.js';
export * from './react/components/OnboardingChipField.js';
export * from './react/components/PillButton.js';
export * from './react/components/PopoverMenu.js';

// Share the existing kit overlay context with consumers of these React primitives.
export { useOverlayContainer, UiKitProvider, type UiKit } from './react/kit.js';
