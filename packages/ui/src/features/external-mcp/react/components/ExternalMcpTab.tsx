// Assembled "External MCP servers" tab: OD as an MCP *client*. Built on top
// of `features/source-config-list`'s generic `SourceConfigList` primitive
// rather than mounting `SourceConfigListView` directly, because that view
// renders its add-form unconditionally inline — OD's own chrome hides the
// form behind an "Add server" button until clicked (see
// `od-settings-external-mcp.png` vs `od-settings-external-mcp-customform.png`
// in the parity handoff screenshots), which the generic view has no prop for.
// This file wires the same two feature hooks
// (`useWiredSourceConfigList`/`useWiredSourceConfigAddForm`) itself and adds
// the header/toggle/footer chrome around them instead.
//
// Known, disclosed gap versus the OD reference: the origin add-server form
// also has a "Display name (optional)" field and a "Need help? Map your MCP
// JSON config" collapsible. Neither is part of the generic primitive's
// contract — `AddSourceInput` has no `label`, and the collapsible is
// MCP-transport-specific presentation, not a generic field kind (see
// `source-config-list`'s own source-map notes). A host wanting either
// composes it locally; this file doesn't fabricate them.
import { useState } from 'react';
import { DRAFT_TEST_SCOPE } from '../../../source-config-list/constants.js';
import type { SourceConfigDependencies } from '../../../source-config-list/ports.js';
import type { SourceConfigItem, SourceFieldSpec, SourceTrustOption } from '../../../source-config-list/types.js';
import { Icon } from '../../../../react/components/Icon.js';
import { useT } from '../../../i18n/index.js';
import { SourceConfigAddForm } from '../../../source-config-list/react/components/SourceConfigAddForm.js';
import { SourceConfigItemCard } from '../../../source-config-list/react/components/SourceConfigItemCard.js';
import { useWiredSourceConfigAddForm } from '../../../source-config-list/react/hooks/useSourceConfigAddForm.js';
import { useWiredSourceConfigList } from '../../../source-config-list/react/hooks/useSourceConfigList.js';
import { MCP_SOURCE_FIELD_SPECS } from '../../constants.js';

export interface ExternalMcpTabProps {
  /** Host-supplied transport adapter — required, same as the generic primitive (no zero-config default is possible for an arbitrary `addSource`). */
  dependencies: SourceConfigDependencies<SourceConfigItem>;
  /** Defaults to the MCP-server shape (id/transport/command/args/env). Override only for a genuinely different source shape. */
  fieldSpecs?: readonly SourceFieldSpec[];
  /** Static/real connection-error banner text (e.g. "can't reach the local daemon"). `null`/omitted renders no banner. Takes a back seat to a real `fetchSources` failure, which always wins when both are present. */
  connectionError?: string | null;
  /** Footer save-status pill text (e.g. "All changes saved"). Omit to render no footer at all. */
  saveStatusLabel?: string;
  /** Footer "Stored at <path>" text. Shown only when `saveStatusLabel` is also given, matching the footer being one unit in the OD reference. */
  configPath?: string;
  /** The trust levels each server card offers. The card renders its trust picker only when this is
   *  non-empty AND the port implements `setTrust`; without it the tab's `setTrust` wiring had no
   *  control that could ever reach it. Omit for no trust picker (the previous, and still default, look). */
  trustOptions?: readonly SourceTrustOption[];
  /** Hooks the tab calls; defaults to the real ones, a test hands in fakes. */
  hooks?: ExternalMcpTabHooks | undefined;
}

export const defaultExternalMcpTabHooks = { useT, useWiredSourceConfigList, useWiredSourceConfigAddForm };
export type ExternalMcpTabHooks = typeof defaultExternalMcpTabHooks;

/**
 * OD as an MCP *client* — distinct from the "MCP server" tab, where the host
 * is the one being connected to. Renders the add-form collapsed by default
 * (OD's own default state); "Add server" reveals it. Presentational
 * composition only: every list/add mutation is the two source-config-list
 * hooks' own, already-tested logic.
 */
export function ExternalMcpTab({
  dependencies, fieldSpecs = MCP_SOURCE_FIELD_SPECS, connectionError = null,
  saveStatusLabel, configPath, trustOptions, hooks = defaultExternalMcpTabHooks,
}: ExternalMcpTabProps) {
  const t = hooks.useT();
  const [formOpen, setFormOpen] = useState(false);
  const list = hooks.useWiredSourceConfigList<SourceConfigItem>({ dependencies });
  const addForm = hooks.useWiredSourceConfigAddForm<SourceConfigItem>({
    dependencies, fieldSpecs,
    onAdded: (source) => { list.addSourceToList(source); setFormOpen(false); },
  });
  const banner = list.error ?? connectionError;
  return (
    <section className="jini-ui-external-mcp-tab">
      <ExternalMcpHeader t={t} formOpen={formOpen} onToggle={() => setFormOpen(open => !open)} />
      {banner ? <div className="jini-ui-external-mcp-banner" role="alert">{t(banner)}</div> : null}
      {formOpen ? <ExternalMcpAddForm list={list} addForm={addForm} fieldSpecs={fieldSpecs} trustOptions={trustOptions} /> : null}
      {list.loading ? (
        <div className="jini-ui-source-config-list-loading" role="status">{t('Loading…')}</div>
      ) : <ExternalMcpSources list={list} fieldSpecs={fieldSpecs} trustOptions={trustOptions} />}
      <ExternalMcpFooter saveStatusLabel={saveStatusLabel} configPath={configPath} />
    </section>
  );
}

type ExternalMcpList = ReturnType<typeof useWiredSourceConfigList<SourceConfigItem>>;
type ExternalMcpAddController = ReturnType<typeof useWiredSourceConfigAddForm<SourceConfigItem>>;
type ExternalMcpSourcesProps = {
  list: ExternalMcpList;
  fieldSpecs: NonNullable<ExternalMcpTabProps['fieldSpecs']>;
  trustOptions: ExternalMcpTabProps['trustOptions'];
};

/** Keep the root's injected translator attached to the tab chrome. */
function ExternalMcpHeader({ t, formOpen, onToggle }: {
  t: ReturnType<typeof useT>; formOpen: boolean; onToggle: () => void;
}) {
  return (
    <div className="jini-ui-external-mcp-head">
      <div>
        <h3>{t('External MCP servers')}</h3>
        <p className="jini-ui-external-mcp-subtitle">{t('Third-party tools for your coding agent.')}</p>
      </div>
      <button type="button" className="jini-ui-external-mcp-add-button" onClick={onToggle} aria-expanded={formOpen}>
        <Icon name="plus" size={14} /><span>{t('Add server')}</span>
      </button>
    </div>
  );
}

/** Pass only a present draft verdict through the exact optional props boundary. */
function ExternalMcpAddForm({ list, addForm, fieldSpecs, trustOptions }: ExternalMcpSourcesProps & {
  addForm: ExternalMcpAddController;
}) {
  const testResult = list.testResults[DRAFT_TEST_SCOPE];
  return (
    <SourceConfigAddForm
      fieldSpecs={fieldSpecs} values={addForm.values} trust={addForm.trust}
      {...(trustOptions && list.capabilities.canSetTrust ? { trustOptions } : {})}
      validation={addForm.validation} submitAttempted={addForm.submitAttempted}
      submitting={addForm.submitting} submitError={addForm.submitError}
      onFieldChange={addForm.setField} onTrustChange={addForm.setTrust}
      onSubmit={() => void addForm.submit()} canTest={list.capabilities.canTest}
      testing={list.isPending(DRAFT_TEST_SCOPE, 'test')}
      {...(testResult ? { testResult } : {})}
      onTest={() => void list.test(undefined, addForm.values)} addLabel="Add server"
    />
  );
}

/** The configured servers, or the empty-state hint when there are none yet. */
function ExternalMcpSources({ list, fieldSpecs, trustOptions, useTHook = useT }: ExternalMcpSourcesProps & {
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  if (list.sources.length === 0) {
    // The banner already says the list could not load; "none configured" would be a guess.
    if (list.error) return null;
    return (
      <div className="jini-ui-external-mcp-empty">
        <p className="jini-ui-external-mcp-empty-title">{t('No MCP servers configured.')}</p>
        <p className="jini-ui-external-mcp-empty-hint">
          {t('Click "Add server" to get started — pick a template or set up a custom stdio / HTTP server.')}
        </p>
      </div>
    );
  }
  return (
    <div className="jini-ui-source-config-list-items">
      {list.sources.map(source => (
        <ExternalMcpSource key={source.id} source={source} list={list} fieldSpecs={fieldSpecs} trustOptions={trustOptions} />
      ))}
    </div>
  );
}

/** One server's actions retain independent pending state and the saved-server identity. */
function ExternalMcpSource({ source, list, fieldSpecs, trustOptions }: ExternalMcpSourcesProps & {
  source: SourceConfigItem;
}) {
  const testResult = list.testResults[source.id];
  return (
    <SourceConfigItemCard
      source={source} fieldSpecs={fieldSpecs} {...(trustOptions ? { trustOptions } : {})}
      capabilities={list.capabilities} removing={list.isPending(source.id, 'remove')}
      refreshing={list.isPending(source.id, 'refresh')} settingTrust={list.isPending(source.id, 'trust')}
      testing={list.isPending(source.id, 'test')} updating={list.isPending(source.id, 'update')}
      onRefresh={() => void list.refresh(source.id)} onRemove={() => void list.remove(source.id)}
      onTrustChange={trust => void list.setTrust(source.id, trust)}
      onTest={() => void list.test(source.id)} onUpdate={patch => void list.update(source.id, patch)}
      {...(testResult ? { testResult } : {})}
    />
  );
}

/** Renders the save-status footer as one unit; a path alone does not show it. */
function ExternalMcpFooter({ saveStatusLabel, configPath, useTHook = useT }: {
  saveStatusLabel: string | undefined;
  configPath: string | undefined;
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  if (!saveStatusLabel) return null;
  return (
    <div className="jini-ui-external-mcp-footer">
      <span className="jini-ui-external-mcp-save-pill">{t(saveStatusLabel)}</span>
      {configPath ? (
        <span className="jini-ui-external-mcp-stored-at">
          {t('Stored at')} <code>{configPath}</code>
        </span>
      ) : null}
    </div>
  );
}
