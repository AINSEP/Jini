import { useState, type ComponentType, type ComponentProps, type RefObject } from "react";
import type { AdminToolRefusalReason } from "@jini-ai/core/contracts/hosted-mcp";
import type { Translate } from "@jini-ai/core/text";
import { buildAllowWritePatch, resolveExternalMcpCardHandles, type useSavedAllowedToolNamesById } from "./ExternalMcpSettingsPanel.hooks.js";
import { ExternalMcpAdmissionsBanner } from "./ExternalMcpAdmissionsBanner.js";
import { ExternalMcpSourcesSection } from "./ExternalMcpSourceRow.js";
import { ExternalMcpAddFormSection, ExternalMcpRemoveConfirmSection, ExternalMcpSettingsHeader } from "./ExternalMcpPanelSections.js";

// Historical host rationale, preserved verbatim with the extracted implementation. References to
// host paths and the original no-Jini-edit constraint describe the pre-extraction composition.
/**
 * @file Tovu's own replacement for `@jini-ai/ui`'s assembled `ExternalMcpTab`, mounted by
 * `SettingsUi.tsx` in its place.
 *
 * `ExternalMcpTab` bundles the header/banner/empty-state/footer chrome AND the two feature hooks
 * (`useWiredSourceConfigList`/`useWiredSourceConfigAddForm`) behind one component that takes a single
 * static `fieldSpecs` prop. That was fine while every server was `stdio`-only; it stopped being
 * enough once a server's real shape depends on the operator's OWN in-progress choices — `stdio` vs
 * `streamable_http`, and `none`/`static_env`/`oauth` credentials. `ExternalMcpTab` has no way to make
 * its `fieldSpecs` prop reactive to a draft it holds privately, so this file recomposes the SAME
 * lower-level pieces (`useWiredSourceConfigList`, `useWiredSourceConfigAddForm`,
 * `SourceConfigAddForm`, `SourceConfigItemCard` — all public exports, no Jini edit involved) itself,
 * owning the add-form's field-spec computation directly. The chrome below is deliberately identical
 * to `ExternalMcpTab.tsx`'s (same class names, same copy for unchanged strings) so it inherits that
 * component's CSS for free from the already-imported `@jini-ai/ui/settings-dialog.css` and so an
 * operator sees no visual change beyond the new fields.
 *
 * ## The two-pass reactive field-spec sync
 *
 * `useWiredSourceConfigAddForm` takes `fieldSpecs` as an ordinary parameter — it is what seeds and
 * validates `values`, not something derived FROM `values`. So `fieldSpecs` cannot be a pure function
 * of the hook's own live draft in the same render that draft changed; the sync effect in
 * `useExternalMcpAddForm` (`ExternalMcpSettingsPanel.hooks.tsx`, which owns this form's state) is
 * exactly that one render of lag, made explicit rather than left to arise by accident. `transportGuess`/
 * `authModeGuess` track the LAST-KNOWN effective transport/auth-mode, and every render recomputes
 * `addFormFieldSpecs` from them; the moment the operator picks a different transport or auth mode,
 * the effect notices the mismatch against `addForm.values` and updates the guess, which — on the very
 * next render — re-derives `addFormFieldSpecs` and therefore what `useSourceConfigAddForm`'s own
 * `validateSourceDraft(fieldSpecs, values)` call requires and what `SourceConfigAddForm` renders.
 * React batches the state updates from the same event, so in practice this resolves within one commit
 * and reads as instant.
 *
 * ## Existing items don't get the same live reactivity while mid-edit
 *
 * Each `SourceConfigItemCard` is handed `fieldSpecs` computed from that ROW's last-SAVED
 * `transport`/`authMode` (`source.fields`), which is exactly right the moment "Edit" is clicked. But
 * `SourceConfigItemCard` owns its `editFields` draft internally (`@jini-ai/ui` does not expose it), so
 * if an operator changes an existing row's transport or auth mode mid-edit, the visible field set
 * does not re-derive until after saving and re-rendering. Disclosed rather than worked around: the
 * common path (setting the transport/auth mode once, when a connection is first created) gets full
 * reactivity via the add form above; changing an existing connection's transport is rare enough, and
 * remains fully correct at load and at save, that duplicating `SourceConfigItemCard`'s internal state
 * to close this gap was not judged worth the added surface for this pass.
 *
 * ## Agent handles
 *
 * The add form is published as `mcp-add` and each configured server as `mcp-server-<slug of its
 * id>`; the `@jini-ai/ui` components derive every control's own handle from those two bases (see
 * that package's `agent-handles.ts` for the scheme, and `rules.ts`'s `buildExternalMcpCardHandles`
 * for how the per-card bases are kept distinct). That is what lets the assistant fill this form on
 * the operator's behalf through `page.find_elements`/`page.fill`/`page.select_option` while the
 * operator watches — the whole point of the reactive form above: a novice asks for a connection
 * instead of learning which of fourteen fields apply to it.
 *
 * The agent does NOT get to finish the job alone, by design. `page.fill` refuses credential
 * fields, so `mcp-add-field-oauth-client-secret` is discoverable and correctly labelled but only a
 * human can type into it. That split is `@jini-ai/agentic`'s guard, not this file's, and is
 * deliberately not routed around.
 *
 * ## Remove asks first (2026-09-08)
 *
 * `SourceConfigItemCard`'s own "Remove" fires `onRemove` on click — no confirm step, and an
 * operator pressing it on a live OAuth connection loses its sealed secret for good (the read API
 * never returns it, so removal means reconnecting from scratch). Rather than editing that card in
 * Jini (this surface is Tovu-only per the outline's "Zero Jini change" rule), `onRemove` here opens
 * `ExternalMcpRemoveConfirmDialog` (`confirmRemoveId` below) and `list.remove` is only ever called
 * from that dialog's own Confirm — see `ExternalMcpRemoveConfirmSection`.
 *
 * ## Per-server Tools modal (2026-09-10, supersedes the 2026-09-08 Connection/Tools `TabBar`)
 *
 * Each configured server renders the unmodified `SourceConfigItemCard` plus a Tovu-owned "Tools"
 * button beside it (`ExternalMcpSourceRow` below), opening `ExternalMcpToolsModal` — a dialog
 * wrapping the unmodified `ExternalMcpToolPicker` — rather than switching to a second tab. This
 * replaces the per-row Connection/Tools `TabBar` this file used from 2026-09-08: with more than one
 * configured server, a flat tab strip left it ambiguous which server's Tools tab an operator was
 * looking at (owner call, 2026-09-10) — a per-row button names its own server unambiguously and
 * scales past two.
 *
 * `SourceConfigItemCard` still exposes no actions/children slot (`@jini-ai/ui`'s own
 * `SourceConfigItemCardProps` has neither), and the outline's "Zero Jini change" rule for this
 * surface still applies, so the button cannot render inside the card's own
 * `.source-config-item-card-actions` cluster next to Remove — the clean fix would be an optional
 * `actions?: ReactNode` prop on that card, rendered inside that same cluster; absent that, the
 * button renders as a Tovu-owned sibling instead (`.external-mcp-source-row` in
 * `styles/external-mcp-tool-picker.css`), `align-items: flex-start` so it stays pinned to the
 * card's own head band rather than drifting down when the card expands to show its fields — the
 * same "content left, action right, same row" idiom this screen's own `.external-mcp-head`
 * (h3/subtitle + "Add server") already uses one level up, applied per-row. This also increases the
 * visual distance between Tools and Remove versus the old tab strip, where both lived in the same
 * per-tab action cluster — deliberate, given Remove is unrecoverable (see "Remove asks first"
 * above).
 *
 * The button still carries the SAVED tool count (`enabledToolCount`, from `parseSavedToolNames`),
 * unchanged from the old tab's own `count`: it must be correct before any probe has run, and
 * deriving it from the picker would mean hoisting that component's state out of itself for a number
 * the roster row already carries. Unlike the old tab, the modal only ever MOUNTS
 * `ExternalMcpToolPicker` while open (`toolsOpen` below) — same as the tab's own conditional render
 * did — so the outbound probe still never fires until an operator actually asks to see this
 * server's tools.
 */

export interface ExternalMcpSettingsPanelProps {
  dependencies: { port: {
    fetchSources: () => Promise<SourceConfigItem[]>;
    addSource: (input: { fields: Record<string, string>; trust?: string }) => Promise<{ ok: boolean; source?: SourceConfigItem; message?: string }>;
    removeSource: (id: string) => Promise<boolean>;
    updateSource?: (id: string, patch: { label?: string; enabled?: boolean; fields?: Record<string, string> }) => Promise<SourceConfigItem | null>;
    testSource?: (id: string | undefined, draft?: Record<string, string>) => Promise<{ ok: boolean; message?: string; latencyMs?: number }>;
  } };
  saveStatusLabel?: string | undefined;
  showTitle?: boolean;
  hooks: {
    useTHook: () => Translate;
    useExternalMcpDriftCopyHook: () => Translate;
    useWiredSourceConfigListHook: (required: { dependencies: ExternalMcpSettingsPanelProps["dependencies"] }) => {
      sources: SourceConfigItem[]; loading: boolean; error: string | null;
      capabilities: { canRefresh: boolean; canSetTrust: boolean; canTest: boolean; canUpdate: boolean };
      testResults: Record<string, { ok: boolean; message?: string; latencyMs?: number }>;
      isPending: (id: string, kind: "add" | "remove" | "refresh" | "trust" | "test" | "update") => boolean;
      reload: () => Promise<void>; addSourceToList: (source: SourceConfigItem) => void;
      remove: (id: string) => Promise<void>; refresh: (id: string) => Promise<void>;
      setTrust: (id: string, trust: string) => Promise<void>;
      test: (id: string | undefined, draft?: Record<string, string>) => Promise<void>;
      update: (id: string, patch: { label?: string; enabled?: boolean; fields?: Record<string, string> }) => Promise<void>;
    };
    useExternalMcpAddFormHook: (required: {
      dependencies: ExternalMcpSettingsPanelProps["dependencies"];
      list: ReturnType<ExternalMcpSettingsPanelProps["hooks"]["useWiredSourceConfigListHook"]>;
    }) => { formOpen: boolean; toggleForm: () => void; cancelForm: () => void; fieldSpecs: SourceFieldSpec[];
      addForm: { values: Record<string, string>; validation: { ok: boolean; issues: { field: string; message: string }[] };
        submitAttempted: boolean; submitting: boolean; submitError: string | null;
        setField: (key: string, value: string) => void; submit: () => Promise<void>; reset: () => void };
    };
    useSavedAllowedToolNamesByIdHook: typeof useSavedAllowedToolNamesById;
    useExternalMcpAdmissionsHook: (saved: ReturnType<typeof useSavedAllowedToolNamesById<SourceConfigItem, "stdio" | "streamable_http">>) => ComponentProps<typeof ExternalMcpAdmissionsBanner<AdmissionDriftConnection>>["controller"];
    useKitT: () => Translate;
    useFocusTrap: (required: { containerRef: RefObject<HTMLElement | null> }, optional?: { active?: boolean }) => void;
    useExternalMcpToolsModalEscape: (required: { onClose: () => void; useFocusTrapHook: ExternalMcpSettingsPanelProps["hooks"]["useFocusTrap"] }, optional?: Record<string, never>) => { dialogRef: RefObject<HTMLDivElement | null>; closeRef: RefObject<HTMLButtonElement | null> };
    useExternalMcpRemoveConfirm: <TCopy>(required: { name: string; isOAuth: boolean; onCancel: () => void; t?: Translate;
      buildCopy: (required: { name: string; isOAuth: boolean }, optional: { t?: Translate }) => TCopy;
      useFocusTrapHook: ExternalMcpSettingsPanelProps["hooks"]["useFocusTrap"];
    }) => { copy: TCopy; dialogRef: RefObject<HTMLDivElement | null> };
    useHostExternalMcpSharedChoice: (required: { serverId: string; onChanged: () => void }) => {
      view: { available: boolean; connections: { credentialId: string; label: string }[]; current: { credentialId: string; status: string; granted: boolean } | null } | undefined;
      error: string; pending: boolean; load: () => Promise<void>;
      chooseSaved: (required: { credentialId: string }, optional?: Record<string, never>) => Promise<void>;
      stopHere: () => Promise<void>; chooseLocal: () => Promise<void>;
    };
    useConnect: (required: { serverId: string; grant: string; onConnected: () => void }, optional: { fallbackError: string }) => {
      state: { phase: "idle"; error?: string } | { phase: "starting" } | { phase: "waiting" } | { phase: "device"; userCode: string; verificationUri: string };
      connect: (optional?: { destination?: "shared" }) => Promise<void>; cancel: () => void;
    };
  };
  kit: {
    Icon: ComponentType<{ name: "plus"; size: number }>;
    InfoTip: ComponentType<{ label: string; triggerLabel: string; agentHandle: string }>;
    SourceConfigAddForm: ComponentType<{
      fieldSpecs: SourceFieldSpec[]; values: Record<string, string>;
      validation: { ok: boolean; issues: { field: string; message: string }[] };
      submitAttempted: boolean; submitting: boolean; submitError?: string;
      onFieldChange: (key: string, value: string) => void; onSubmit: () => void;
      canTest: boolean; testing: boolean; testResult?: { ok: boolean; message?: string; latencyMs?: number };
      onTest: () => void; addLabel: string; agentHandle: string; onCancel: () => void;
    }>;
    SourceConfigItemCard: ComponentType<{
      source: SourceConfigItem; agentHandle: string; fieldSpecs: SourceFieldSpec[];
      capabilities: ReturnType<ExternalMcpSettingsPanelProps["hooks"]["useWiredSourceConfigListHook"]>["capabilities"];
      removing: boolean; refreshing: boolean; settingTrust: boolean; testing: boolean; updating: boolean;
      onRefresh: () => void; onRemove: () => void; onTest: () => void;
      onUpdate: (patch: { label?: string; enabled?: boolean; fields?: Record<string, string> }) => void;
      testResult?: { ok: boolean; message?: string; latencyMs?: number };
    }>;
    ExternalMcpSharedChoice: ComponentType<{ serverId: string; busy: boolean; signIn: () => void; onChanged: () => void; t: Translate; useExternalMcpSharedChoiceHook: ExternalMcpSettingsPanelProps["hooks"]["useHostExternalMcpSharedChoice"] }>;
    ExternalMcpToolsModal: ComponentType<{
      name: string; cardHandle: string; onClose: () => void; serverId: string; connectionEnabled: boolean;
      allowedToolNames: string | undefined; writeAllowedToolNames: string | undefined; saving: boolean;
      onSave: (fields: { allowedToolNames: string; writeAllowedToolNames: string }) => void;
      useExternalMcpToolsModalEscapeHook: ExternalMcpSettingsPanelProps["hooks"]["useExternalMcpToolsModalEscape"];
      useTHook: () => Translate; useExternalMcpDriftCopyHook: () => Translate;
      pickerCollaborators: ExternalMcpSettingsPanelProps["deps"]["pickerCollaborators"];
    }>;
    ExternalMcpRemoveConfirmDialog: ComponentType<{ name: string; isOAuth: boolean; cardHandle: string; onConfirm: () => void; onCancel: () => void; t: Translate;
      ConfirmDialog: ExternalMcpSettingsPanelProps["kit"]["ConfirmActionDialog"];
      buildCopy: ExternalMcpSettingsPanelProps["deps"]["buildExternalMcpRemoveConfirmCopy"];
      useExternalMcpRemoveConfirmHook: ExternalMcpSettingsPanelProps["hooks"]["useExternalMcpRemoveConfirm"];
      useFocusTrapHook: ExternalMcpSettingsPanelProps["hooks"]["useFocusTrap"];
    }>;
    ConfirmActionDialog: ComponentType<{
      dialogRef: RefObject<HTMLDivElement | null>; titleId: string; title: string; body: string;
      onCancel: () => void; onConfirm: () => void; cancelText: string; confirmText: string;
      cancelHandle: string; cancelAgentLabel: string; confirmHandle: string; confirmAgentLabel: string;
    }>;
  };
  deps: {
    buildExternalMcpCardHandles: (required: { sourceIds: string[] }) => string[];
    buildExternalMcpFieldSpecs: (fields: Record<string, string>, optional: { t: Translate }) => SourceFieldSpec[];
    sourceDisplayLabel: (required: { source: SourceConfigItem; fieldSpecs: SourceFieldSpec[] }) => string;
    isBuiltInExternalMcpSource: (required: { source: SourceConfigItem }) => boolean;
    externalMcpNeedsSignIn: (required: { source: SourceConfigItem }) => boolean;
    resolveExternalMcpEffectiveTransport: (fields: Record<string, string>) => "stdio" | "streamable_http";
    resolveExternalMcpEffectiveAuthMode: (fields: Record<string, string>) => "none" | "static_env" | "oauth";
    parseSavedToolNames: (required: { value: string | undefined }) => string[];
    grantWriteFieldValue: (required: { currentWriteAllowedToolNames: string | undefined; remoteName: string }) => string;
    buildExternalMcpRemoveConfirmCopy: (required: { name: string; isOAuth: boolean }, optional: { t?: Translate }) => { title: string; body: string };
    describeDriftHeadline: (required: { connections: readonly AdmissionDriftConnection[]; copy: ExternalMcpSettingsPanelProps["deps"]["driftCopy"] }) => string;
    driftCopy: {
      readonly refusal: Readonly<Record<Exclude<AdminToolRefusalReason, "not-in-operator-allowlist">, { kind: AdmissionDriftKind; key: string }>>;
      readonly refusedFallback: string; readonly notOffered: string; readonly inertWriteGrant: string; readonly stillLive: string;
      readonly notRunning: string; readonly disabledButRunning: string; readonly removedButStillRunning: string;
      readonly decryptFailed: string; readonly failedToStart: string; readonly launcherMissing: string;
      readonly restartHeadline: string; readonly noRestartHeadline: string; readonly needsSignIn: string;
    };
    pickerCollaborators: {
      useExternalMcpDriftCopyHook: () => Translate; useTHook: () => Translate;
      productVars: Readonly<{ productName: string }>;
      useWiredExternalMcpToolPickerHook: (required: { serverId: string; active: boolean; allowedToolNames: string | undefined; writeAllowedToolNames: string | undefined; t: Translate }) => {
        readonly loading: boolean; readonly refreshing: boolean; readonly unreachable: string | null; readonly rows: readonly ToolPickerRow[];
        readonly advertisedCount: number; readonly enabledCount: number; readonly dirty: boolean;
        setEnabled: (remoteName: string, enabled: boolean) => void; setMayWrite: (remoteName: string, mayWrite: boolean) => void;
        reset: () => void; refresh: () => void; fieldValues: () => { allowedToolNames: string; writeAllowedToolNames: string };
      };
      useToolRowHandlesHook: (required: { base: string; rows: readonly ToolPickerRow[] }, optional?: Record<string, never>) => string[];
      useToolPickerFilterHook: (rows: readonly ToolPickerRow[], deps: { handles: readonly string[]; base: string; setEnabled: (remoteName: string, enabled: boolean) => void }) => {
        query: string; setQuery: (query: string) => void; visible: { row: ToolPickerRow; handle: string }[];
        canSelectAll: boolean; canSelectNone: boolean; selectVisible: (enabled: boolean) => void;
      };
    };
    EXTERNAL_MCP_PRODUCT_VARS: { productName: string };
    EXTERNAL_MCP_ADD_FORM_HANDLE: string;
  };
}

type AdmissionDriftKind = "needs-write-grant" | "destructive" | "not-offered" | "inert-write-grant" | "server-side-defect" | "still-live-after-removal" | "not-running" | "disabled-but-running" | "removed-but-still-running" | "decrypt-failed" | "failed-to-start" | "missing-launcher" | "needs-sign-in";
type AdmissionDriftConnection = {
  readonly connectionId: string; readonly notLoaded: readonly string[]; readonly liveToolCount: number; readonly savedToolCount: number;
  readonly entries: readonly { readonly connectionId: string; readonly remoteName: string | null; readonly kind: AdmissionDriftKind; readonly messageKey: string; readonly messageVars: Readonly<Record<string, string>> }[];
};
type ToolPickerRow = {
  readonly remoteName: string; readonly description: string; readonly enabled: boolean; readonly mayWrite: boolean;
  readonly writeDeclared: boolean; readonly destructiveDeclared: boolean; readonly hintsAbsent: boolean; readonly kind: "advertised" | "absent";
};

type SourceConfigItem = { id: string; label?: string; trust?: string; enabled?: boolean; fields: Record<string, string>; status?: "idle" | "testing" | "connected" | "error"; statusMessage?: string };
type SourceFieldSpec = { key: string; label: string; kind: "text" | "url" | "password" | "select" | "textarea" | "secret-textarea"; placeholder?: string; required?: boolean; options?: { value: string; label: string }[] };

/**
 * Mirrors `@jini-ai/ui`'s own `source-config-list/constants.ts`'s `DRAFT_TEST_SCOPE` — the pseudo-id
 * that feature's `useSourceConfigList().test`/`.isPending`/`.testResults` key a "test before save"
 * call on, for the add-form's still-unsaved draft. Not part of that package's public barrel (only
 * `MASK_CHAR` and its two siblings are re-exported from `constants.ts`), so it is restated here
 * rather than imported — same restatement `use-external-mcp.hooks.ts`'s own header describes for
 * `SourceUpdateInput`. Must keep matching the private constant it mirrors; `ExternalMcpTab.tsx` in
 * Jini is the source of truth for the literal value.
 */
const DRAFT_TEST_SCOPE = "__draft__";

export function ExternalMcpSettingsPanel({ dependencies, saveStatusLabel, showTitle = true, hooks, kit, deps }: ExternalMcpSettingsPanelProps, _optional = {}) {
  const { useTHook, useWiredSourceConfigListHook, useExternalMcpAddFormHook, useSavedAllowedToolNamesByIdHook, useExternalMcpAdmissionsHook, useExternalMcpDriftCopyHook } = hooks;
  const { buildExternalMcpCardHandles, resolveExternalMcpEffectiveTransport, externalMcpNeedsSignIn } = deps;
  const t = useTHook();
  // The id of the source Remove was pressed for, until Confirm or Cancel resolves it — see this
  // file's own "Remove asks first" header note. `null` means no confirmation dialog is open.
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const list = useWiredSourceConfigListHook({ dependencies });
  // The "Add server" form: open state, draft, and the lagged field-spec sync this file's header
  // describes — all owned by the hook.
  const { formOpen, toggleForm, cancelForm, fieldSpecs: addFormFieldSpecs, addForm } = useExternalMcpAddFormHook({
    dependencies,
    list,
  });
  const banner = list.error;
  const cardHandles = resolveExternalMcpCardHandles({ sources: list.sources, buildHandles: buildExternalMcpCardHandles });
  // What the RUNNING assistant admitted, as opposed to what this tab saved — two different objects,
  // because `Jini packages/mcp/src/federation/trust.ts` R5 freezes the admitted set at connect. Until this banner
  // existed the gap was visible only in the daemon's boot terminal.
  const savedAllowedToolNamesById = useSavedAllowedToolNamesByIdHook({ sources: list.sources, resolveTransport: resolveExternalMcpEffectiveTransport, needsSignIn: externalMcpNeedsSignIn });
  const admissions = useExternalMcpAdmissionsHook(savedAllowedToolNamesById);
  const tDrift = useExternalMcpDriftCopyHook();
  return <ExternalMcpSettingsPanelBody hooks={hooks} kit={kit} deps={deps} list={list} t={t} tDrift={tDrift}
    showTitle={showTitle} saveStatusLabel={saveStatusLabel} formOpen={formOpen} toggleForm={toggleForm} cancelForm={cancelForm}
    addFormFieldSpecs={addFormFieldSpecs} addForm={addForm} banner={banner} cardHandles={cardHandles} admissions={admissions}
    confirmRemoveId={confirmRemoveId} setConfirmRemoveId={setConfirmRemoveId} />;
}

type ExternalMcpPanelView = Pick<ExternalMcpSettingsPanelProps, "hooks" | "kit" | "deps" | "saveStatusLabel"> & {
  list: ReturnType<ExternalMcpSettingsPanelProps["hooks"]["useWiredSourceConfigListHook"]>;
  t: Translate; tDrift: Translate; showTitle: boolean; formOpen: boolean;
  toggleForm: () => void; cancelForm: () => void;
  addFormFieldSpecs: SourceFieldSpec[];
  addForm: ReturnType<ExternalMcpSettingsPanelProps["hooks"]["useExternalMcpAddFormHook"]>["addForm"];
  banner: string | null; cardHandles: string[];
  admissions: ReturnType<ExternalMcpSettingsPanelProps["hooks"]["useExternalMcpAdmissionsHook"]>;
  confirmRemoveId: string | null; setConfirmRemoveId: (id: string | null) => void;
};

function ExternalMcpSettingsPanelBody(props: ExternalMcpPanelView, _optional = {}) {
  const { hooks, kit, deps, list, cardHandles, t, tDrift, confirmRemoveId, setConfirmRemoveId, saveStatusLabel } = props;
  return (
    <section className="external-mcp-tab">
      {ExternalMcpPanelHead(props)}

      <ExternalMcpSourcesSection
        kit={kit} hooks={hooks} deps={deps}
        list={list}
        cardHandles={cardHandles}
        t={t}
        tDrift={tDrift}
        onRequestRemove={setConfirmRemoveId}
      />

      <ExternalMcpRemoveConfirmSection
        kit={kit} hooks={hooks} deps={deps}
        confirmRemoveId={confirmRemoveId}
        sources={list.sources}
        cardHandles={cardHandles}
        t={t}
        tDrift={tDrift}
        onConfirm={(sourceId) => {
          setConfirmRemoveId(null);
          void list.remove(sourceId);
        }}
        onCancel={() => setConfirmRemoveId(null)}
      />

      {saveStatusLabel ? (
        <div className="external-mcp-footer">
          <span className="external-mcp-save-pill">{t(saveStatusLabel)}</span>
        </div>
      ) : null}
    </section>
  );
}

function ExternalMcpPanelHead(props: ExternalMcpPanelView, _optional = {}) {
  const { kit, deps, list, t, tDrift, showTitle, formOpen, toggleForm, cancelForm, addFormFieldSpecs, addForm, banner, admissions, setConfirmRemoveId } = props;
  return <>
      <ExternalMcpSettingsHeader kit={kit} showTitle={showTitle} t={t} tDrift={tDrift} toggleForm={toggleForm} formOpen={formOpen} banner={banner} />

      <ExternalMcpAddFormSection
        kit={kit} deps={deps}
        t={t}
        open={formOpen}
        fieldSpecs={addFormFieldSpecs}
        addForm={addForm}
        canTest={list.capabilities.canTest}
        testing={list.isPending(DRAFT_TEST_SCOPE, "test")}
        testResult={list.testResults[DRAFT_TEST_SCOPE]}
        onTest={() => void list.test(undefined, addForm.values)}
        // Cancel discards the draft, not just hides it — see `useExternalMcpAddForm`'s `cancelForm`.
        onCancel={cancelForm}
      />

      <ExternalMcpAdmissionsBanner<AdmissionDriftConnection> describeHeadline={(required) => deps.describeDriftHeadline({ ...required, copy: deps.driftCopy })}
        controller={admissions}
        t={tDrift}
        onRequestRemove={setConfirmRemoveId}
        onAllowWrite={(connectionId, remoteName) => {
          const patch = buildAllowWritePatch({ sources: list.sources, connectionId, remoteName, grantWriteFieldValue: deps.grantWriteFieldValue });
          if (patch) void list.update(connectionId, patch);
        }}
      />

  </>;
}

export function bindExternalMcpSettingsPanel({ hooks, kit, deps }: Pick<ExternalMcpSettingsPanelProps, "hooks" | "kit" | "deps">, _optional = {}) {
  return function BoundExternalMcpSettingsPanel(props: Omit<ExternalMcpSettingsPanelProps, "hooks" | "kit" | "deps">, _optional = {}) {
    return <ExternalMcpSettingsPanel {...props} kit={kit} deps={deps} hooks={hooks} />;
  };
}
