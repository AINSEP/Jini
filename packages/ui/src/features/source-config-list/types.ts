/**
 * Generic "add a source by URL/key, set trust, list, per-item test/refresh/
 * remove" domain types. This shape recurs independently at least 4 times in
 * the origin product's `apps/web/src/components/` tree — see
 * `archived UI provenance ledger`'s `features/source-config-list/` section for
 * full per-source provenance (which behaviors came from which file, and what
 * did NOT make it into this generic primitive).
 *
 * Deliberately generic over `TSource`: unlike `features/connectors/`'s fixed
 * `Connector` shape, each of the four origin sources (MCP servers, BYOK
 * provider keys, plugin marketplaces, onboarding BYOK setup) has genuinely
 * different fields — a URL here, an API key there, a model name elsewhere.
 * `SourceFieldSpec[]` is the host-supplied seam that lets one component
 * render all of them.
 */

/**
 * Which UI control a field renders as.
 *
 * `secret-textarea` is a multi-line field whose CONTENT is secret-bearing but
 * whose structure is not — the motivating case is an MCP server's
 * `KEY=VALUE`-per-line environment block, where the variable NAMES are exactly
 * what an operator needs to see and the VALUES are exactly what must not leak.
 * Neither existing kind expressed that: `password` masks the whole blob
 * (including the names) and collapses a textarea to one line, while plain
 * `textarea` claims nothing is sensitive and rendered live tokens verbatim in
 * the read-only card. See {@link maskFieldValue}. Its reveal gate (masked +
 * read-only until "Show" is clicked) in `SourceConfigField` only applies to a
 * field that already has a stored value — a field with nothing to protect is
 * immediately editable.
 */
export type SourceFieldKind = 'text' | 'url' | 'password' | 'select' | 'textarea' | 'secret-textarea';

export interface SourceFieldOption {
  value: string;
  label: string;
}

/**
 * Host-supplied description of one editable field on a source (e.g. `url`,
 * `apiKey`, `model`, `command`). The generic primitive never hardcodes which
 * fields a "source" has — a host lists exactly the fields its own source
 * shape needs.
 */
export interface SourceFieldSpec {
  key: string;
  label: string;
  kind: SourceFieldKind;
  placeholder?: string;
  required?: boolean;
  /** Only read when `kind === 'select'`. */
  options?: SourceFieldOption[];
}

/** Arbitrary field values keyed by `SourceFieldSpec.key`. */
export type SourceFieldValues = Record<string, string>;

/**
 * A host-supplied trust/authorization-level option (e.g. the origin
 * `PluginsView.tsx`'s restricted/trusted/official, or a host's own
 * vocabulary entirely). Deliberately generic — this primitive never bakes in
 * one product's trust vocabulary; a host that has no trust concept at all
 * (the origin MCP-server shape has none) simply omits `trustOptions`.
 */
export interface SourceTrustOption {
  value: string;
  label: string;
}

/**
 * The trust selector's two inputs, bound together. The selector only renders when `trustOptions` is
 * non-empty, so its change handler is required exactly when options can be present and may be
 * omitted when they are not — a host whose sources have no trust concept passes neither, instead of a
 * no-op `onTrustChange` that can never fire. Passing options (even possibly-undefined ones) still
 * requires the handler, so every pre-existing caller type-checks unchanged.
 */
export type SourceTrustSelectorProps =
  | { trustOptions?: readonly SourceTrustOption[] | undefined; onTrustChange: (trust: string) => void }
  | { trustOptions?: undefined; onTrustChange?: undefined };

export type SourceConnectionStatus = 'idle' | 'testing' | 'connected' | 'error';

export interface SourceTestResult {
  ok: boolean;
  message?: string;
  latencyMs?: number;
}

/**
 * One configured source (an MCP server, a BYOK provider key, a plugin
 * marketplace, ...). `fields` carries whatever host-defined shape the
 * matching `SourceFieldSpec[]` describes.
 */
export interface SourceConfigItem {
  id: string;
  label?: string;
  trust?: string;
  enabled?: boolean;
  fields: SourceFieldValues;
  status?: SourceConnectionStatus;
  statusMessage?: string;
  /**
   * Set by `SourceConfigPort.updateSource` on the item it resolves when the write was refused: the
   * reason, for the card that asked. Never kept in the list.
   */
  updateError?: string;
}

/** What `useSourceConfigList().update` resolves: whether the port stored the patch, and why not. */
export type SourceUpdateResult = { ok: true } | { ok: false; message?: string };

export type SourceActionKind = 'add' | 'remove' | 'refresh' | 'trust' | 'test' | 'update';

/**
 * Patch for an existing, already-persisted source's editable state —
 * `enabled` (on/off) and/or `label`/`fields` (expand-to-edit), ported in
 * spirit from `McpClientSection.tsx`'s `McpRow` (see `ports.ts`'s
 * `updateSource` doc comment). Every key is optional so a host UI can send
 * only what actually changed (e.g. just `{ enabled }` from the summary-row
 * toggle, without touching `label`/`fields`).
 */
export interface SourceUpdateInput {
  label?: string;
  enabled?: boolean;
  fields?: SourceFieldValues;
}

export interface SourceDraftIssue {
  field: string;
  message: string;
}

export interface SourceDraftValidation {
  ok: boolean;
  issues: SourceDraftIssue[];
}

export interface AddSourceInput {
  fields: SourceFieldValues;
  trust?: string;
}

export interface AddSourceResult<TSource extends SourceConfigItem = SourceConfigItem> {
  ok: boolean;
  source?: TSource;
  message?: string;
}
