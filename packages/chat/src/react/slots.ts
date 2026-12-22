/**
 * @module slots
 *
 * The slot/adapter interfaces a host injects into `<JiniChatProvider>` (or
 * passes directly to a headless hook) to supply everything this package
 * deliberately does not own: project/workspace file access, model/agent
 * optional picker overrides, composer extension points, attachment rendering,
 * analytics, and i18n. Every OD-domain widget (OdCard, design-toolbox, brand-browser,
 * plugin folders, sketch preview, comments/annotation, AMR billing,
 * model/agent picker, file preview) is a host concern reached through one of
 * these slots — see `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §2, which
 * this module implements field-for-field.
 *
 * Only `import type { ReactNode }` is used here (no JSX, no React runtime
 * value import), so this file stays at the package's top level per the
 * react-layout policy in `ADS-memory/reports/jini-port/god-components-extraction-plan.md`
 * — everything that actually renders (hooks, components) lives under
 * `react/`.
 */
import type { ReactNode } from 'react';
import type { ChatAttachment } from '../core/index.js';
import type { ArtifactFile } from './artifact-types.js';



/**
 * Replaces OD's threaded `Project`/`ProjectFile`/`Workspace` props
 * (`providers/registry.projectFileUrl`/`projectRawUrl`) with one injected
 * value a host supplies once, high in its tree.
 */
export interface ProjectContextValue {
  projectId: string | null;
  files: ArtifactFile[];
  resolveFileUrl: (path: string) => string;
  resolveRawUrl: (path: string) => string;
  uploadFiles?: (files: File[]) => Promise<ChatAttachment[]>;
  linkedDirs?: string[];
}

/** One selectable agent/model entry a host's picker UI lists. */
export interface AgentOption {
  id: string;
  label: string;
  description?: string;
  models?: string[];
}

export interface AgentSelection {
  agentId: string;
  model?: string;
  sessionMode?: string;
}

/**
 * Optional custom model/agent picker slot for lower-level Composer consumers.
 * The self-contained `ChatPane` exports its own default `AgentRuntimePicker`;
 * this slot remains useful when composing the headless primitives directly.
 */
export interface ModelAgentPickerSlot {
  value: AgentSelection;
  onChange: (next: AgentSelection) => void;
  render?: (props: { value: AgentSelection; onChange: (next: AgentSelection) => void; agents: AgentOption[] }) => ReactNode;
}

/** Generalizes `ComposerPlusMenu`/`LibraryPicker`/Figma-import/plugin entries. */
export interface ComposerPlusItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void | Promise<ChatAttachment | null>;
  /**
   * Set to show this item inside the "+" menu with a submenu of these rows. `onSelect` then runs
   * each time the submenu opens, so a host can refresh the rows.
   */
  submenu?: readonly ComposerPlusRow[];
}

/** One submenu row of a {@link ComposerPlusItem}. */
export interface ComposerPlusRow {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Set to render an on/off switch; `onSelect` flips it and the menu stays open. */
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => unknown;
}

/**
 * Declares that a `ComposerDiscoveryItem` accepts a trailing argument, e.g. `/mcp <server-id>`.
 * Read only for its PRESENCE and `required` flag — never a typed value, never a host taxonomy,
 * same law as `kind` below. `placeholder` is menu chrome (e.g. `<query>`); `required` only gates
 * whether Enter/Tab may invoke with an empty argument, never what the argument means.
 */
export interface ComposerDiscoveryArgument {
  placeholder: string;
  required?: boolean;
}

/**
 * One provider-neutral resource the host wants the composer to expose.
 *
 * `kind` is intentionally an open string: Jini filters and renders the value but never switches
 * on a host-owned taxonomy such as "plugin" or "skill". `insertText` is the text Jini places in
 * the draft when the item is selected; hosts that need a side effect can use
 * `onDiscoverySelect` without coupling the package to an inventory provider.
 */
export interface ComposerDiscoveryItem {
  id: string;
  label: string;
  description?: string;
  kind?: string;
  keywords?: readonly string[];
  insertText?: string;
  /**
   * Stable, untranslated word matched against typed input after `/`, e.g. `"mcp"` for `/mcp`.
   * An item with no `command` never participates in slash-argument grammar — it keeps today's
   * macro behavior exactly (plus-menu and fuzzy label/description/kind/keyword matching only).
   * Kept separate from `label`, which is translated at render time and therefore unsafe as a
   * match key the instant a second locale exists.
   */
  command?: string;
  /** See {@link ComposerDiscoveryArgument}. Absent for a command with no trailing argument. */
  argument?: ComposerDiscoveryArgument;
  /**
   * Presence-only signal that the host treats this item's effect as consequential enough to
   * warrant confirmation before it commits. Jini never disables or gates selection on this — it
   * is the host's own concern once `onDiscoverySelect` runs; the package may render it as a cue.
   */
  needsConfirmation?: boolean;
}

/** A labelled group in the composer's add menu and slash autocomplete. */
export interface ComposerDiscoveryGroup {
  id: string;
  label: string;
  items: readonly ComposerDiscoveryItem[];
}

export interface ComposerDiscoverySelection {
  item: ComposerDiscoveryItem;
  source: 'plus' | 'slash';
  /**
   * Present only when `item.command` is set and a selection was resolved past the "still
   * completing the command word" stage (see `resolveComposerSlashInvocation` in
   * `composer-discovery.ts`): `null` when no separator was typed (`/mcp`), `''` when a separator
   * was typed with nothing after it (`/mcp `), otherwise the verbatim trailing text.
   */
  argument?: string | null;
}

/** A host effect's synchronous or resolved return value. Absent/`void` leaves the draft untouched. */
export interface ComposerDiscoveryOutcome {
  /** Replace the draft only when the host explicitly supplies this property. */
  draft?: string;
}

/** One `@`-mention entry an OD skill/file/plugin picker (or any host source) supplies. */
export interface MentionResult {
  id: string;
  label: string;
  description?: string;
  insertText?: string;
}

export interface MentionSource {
  id: string;
  label: string;
  /** Trigger character(s), e.g. `'@'`. Defaults to `'@'` when omitted. */
  trigger?: string;
  search: (query: string) => MentionResult[] | Promise<MentionResult[]>;
}

export interface ComposerSlots {
  plusMenuItems?: ComposerPlusItem[];
  /** Data-only host inventory rendered by the generic grouped add and slash primitives. */
  discoveryGroups?: readonly ComposerDiscoveryGroup[];
  /**
   * Optional host effect invoked after Jini applies the selected item's draft insertion (for a
   * plain macro item) or, for a `command`-bearing item, once an invocation is resolved (see
   * `ComposerDiscoverySelection.argument`). The host may return a {@link ComposerDiscoveryOutcome}
   * to set the final draft — e.g. replacing `/search cats` with the composed instruction text a
   * tool call produced — without owning any part of the trigger/filter/keyboard mechanism.
   */
  onDiscoverySelect?: (selection: ComposerDiscoverySelection) => void | ComposerDiscoveryOutcome | Promise<void | ComposerDiscoveryOutcome>;
  mentionSources?: MentionSource[];
  /**
   * The composer's pinned-context zone: whatever a host wants pinned above the input — a
   * SessionModeToggle/DesignSystemSwitchPicker-equivalent, selected plugins, MCP servers, or
   * anything else a future host adds. Deliberately not typed or named after any one of those; this
   * package renders and animates the zone (see `CHAT_PANE_STYLES`'s `.jini-composer-leading`
   * rules) without knowing what a "plugin" or "MCP" is. `undefined`/`null`/absent renders nothing
   * — no reserved space, no seam, no motion — so an idle composer looks exactly like one with no
   * such prop at all.
   *
   * `ChatPane` consumers: read this through its own top-level `leadingAccessory` prop instead —
   * `ChatPaneProps['composerSlots']` excludes this key (see that type's doc) because `ChatPane`
   * always assembles this slot from that prop alone.
   */
  leadingAccessories?: ReactNode;
  /** Host controls rendered before the send action, such as an agent/model picker. */
  footerAccessories?: ReactNode;
  /**
   * Host controls rendered at the START of the footer row, immediately after the attach/discovery
   * "+" trigger — for a control that belongs with the composer's other action-row buttons (e.g. a
   * push-to-talk mic button) rather than in {@link leadingAccessories}'s pinned-context zone above
   * the input, or in {@link footerAccessories}'s slot (reserved for an agent/model picker, which
   * follows this one; only the send group is pushed to the row's far end).
   */
  footerLeadingAccessory?: ReactNode;
  onAttach?: (a: ChatAttachment) => void;
  annotationAdapter?: AnnotationAdapter;
}

export interface AttachmentTraySlot {
  attachments: ChatAttachment[];
  onRemove: (id: string) => void;
  /** Host renders exotic attachment kinds it knows about; falls back to the built-in chip. */
  renderItem?: (a: ChatAttachment) => ReactNode;
}

/** Optional comment/annotation bridge (OD's `comments.ts` + `PreviewDrawOverlay`). */
export interface AnnotationAdapter {
  enabled: boolean;
  toAttachment: (selection: unknown) => ChatAttachment;
  displayName: (a: ChatAttachment) => string;
}

/** Host-supplied file-preview UI (OD's `FileViewer`/`FileWorkspace` are product-specific). */
export interface FilePreviewSlot {
  render: (props: { file: ArtifactFile; onClose?: () => void }) => ReactNode;
}

/** Default no-op; a host wires its own analytics provider through this shape. */
export interface AnalyticsAdapter {
  track: (event: string, props?: Record<string, unknown>) => void;
}

/**
 * Default passthrough (`t(key)` returns `key`); a host supplies a real
 * dictionary-backed translator. Every user-facing string in this package's
 * components is wrapped in `useT()`'s `t()` — the English string itself is
 * the key, per the i18n policy in
 * `ADS-memory/reports/jini-port/god-components-extraction-plan.md`.
 *
 * The provider can also select a bundled adapter from its optional locale.
 */
export interface I18nAdapter {
  t: (key: string, vars?: Record<string, string | number>) => string;
  locale: string;
}
