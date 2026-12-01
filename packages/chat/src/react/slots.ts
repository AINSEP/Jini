/** Host-injected composer, attachment and translation contracts. */
import type { ReactNode } from 'react';
import type { ChatAttachment } from '../core/index.js';

/** The standalone composer only needs the host uploader; file links belong to the pane. */
export interface ProjectContextValue {
  uploadFiles?: (files: File[]) => Promise<ChatAttachment[]>;
}

export interface AgentSelection {
  agentId: string;
  model?: string;
  sessionMode?: string;
}

/** Generalizes `ComposerPlusMenu`/`LibraryPicker`/Figma-import/plugin entries. */
export interface ComposerPlusItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void | Promise<ChatAttachment | null>;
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
}

export interface AttachmentTraySlot {
  attachments: ChatAttachment[];
  onRemove: (id: string) => void;
  /** Host renders exotic attachment kinds it knows about; falls back to the built-in chip. */
  renderItem?: (a: ChatAttachment) => ReactNode;
}

/**
 * Default passthrough (`t(key)` returns `key`); a host supplies a real
 * dictionary-backed translator. Every user-facing string in this package's
 * components is wrapped in `useT()`'s `t()` — the English string itself is
 * the key, per the i18n policy in
 * `ADS-memory/reports/jini-port/god-components-extraction-plan.md`.
 */
export interface I18nAdapter {
  t: (key: string, vars?: Record<string, string | number>) => string;
  locale: string;
}
