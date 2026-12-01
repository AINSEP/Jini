import { agentHandleProps, agentSubHandle } from '@jini-ai/core/agent-handles';
import { useState } from 'react';
import { useT } from '../../../i18n/index.js';
import { sourceConfigFieldHandle } from '../../agent-handles.js';
import {
  issueForField,
  maskFieldValue,
  sourceDisplayLabel,
  validateSourceDraft,
} from '../../rules.js';
import type {
  SourceConfigItem,
  SourceFieldSpec,
  SourceFieldValues,
  SourceTestResult,
  SourceTrustSelectorProps,
  SourceUpdateInput,
} from '../../types.js';
import { SourceConfigField } from './SourceConfigField.js';
import { SourceConfigTestControl } from './SourceConfigTestControl.js';
import { SourceConfigTrustOptions } from './SourceConfigTrustOptions.js';
import type { SourceConfigListCapabilities } from '../hooks/useSourceConfigList.js';

/** Every item-card prop except the trust selector's pair (see {@link SourceTrustSelectorProps}). */
export interface SourceConfigItemCardBaseProps<TSource extends SourceConfigItem> {
  source: TSource;
  fieldSpecs: readonly SourceFieldSpec[];
  capabilities: SourceConfigListCapabilities;
  removing: boolean;
  refreshing: boolean;
  settingTrust: boolean;
  testing: boolean;
  /** Set while a `label`/`enabled`/`fields` patch (see `ports.ts`'s `updateSource`) is in flight for this item. */
  updating: boolean;
  testResult?: SourceTestResult;
  onRefresh: () => void;
  onRemove: () => void;
  onTest: () => void;
  /** Patches this item's `label`/`enabled`/`fields`. Only ever called when `capabilities.canUpdate` is true. */
  onUpdate: (patch: SourceUpdateInput) => void;
  /**
   * This card's own agent handle — publishes the card and every control on it
   * to `@jini-ai/agentic`'s `page.*` verbs. A plain string, not a per-element
   * map: the caller names the card, this component names its own parts and
   * supplies each one's role and label, because only it knows which of its
   * eight-or-so controls are rendered for a given `capabilities`/expansion/
   * edit state. Omit and no `data-agent-*` markup is emitted at all.
   *
   * A list renders many of these, so the caller is responsible for handing
   * each card a DISTINCT base — two cards under the same base would publish
   * duplicate handles and make every verb on them ambiguous. See the table
   * below and `../../agent-handles.ts`.
   */
  agentHandle?: string;
}

/** `onTrustChange` is required only together with `trustOptions` — see {@link SourceTrustSelectorProps}. */
export type SourceConfigItemCardProps<TSource extends SourceConfigItem> = SourceConfigItemCardBaseProps<TSource> & SourceTrustSelectorProps;

/**
 * One configured source: a collapsed summary row (an always-visible
 * enable/disable toggle when the source declares `enabled` at all, plus
 * label + trust badge/select) that expands to show every field (masked for
 * `password`-kind values) and the per-item refresh/remove/test actions —
 * capability-gated by which optional port methods the host's `capabilities`
 * reports, so a source shape with no trust concept (the origin MCP-server
 * shape) never renders a trust control at all. Ported in spirit from
 * `McpClientSection.tsx`'s expand-to-edit `McpRow` (enable toggle + editable
 * label/fields when expanded) and `PluginsView.tsx`'s `SourcesPanel`
 * marketplace card.
 *
 * ## Agent handles
 *
 * Given `agentHandle="mcp-server-1"` this publishes, whenever the control in
 * question is actually rendered:
 *
 * | element | handle | role |
 * |---|---|---|
 * | the card | `mcp-server-1` | `region` |
 * | enable/disable toggle | `mcp-server-1-enabled` | `checkbox` |
 * | expand/collapse summary | `mcp-server-1-expand` | `button` |
 * | trust selector | `mcp-server-1-trust` | `field` |
 * | refresh / remove | `mcp-server-1-refresh` / `-remove` | `button` |
 * | edit / save / cancel | `mcp-server-1-edit` / `-save` / `-cancel` | `button` |
 * | the label input (editing) | `mcp-server-1-label` | `field` |
 * | one field (editing) | `mcp-server-1-field-<kebab-cased key>` | `field` |
 * | the test control | `mcp-server-1-test` / `-test-status` | `button` / `status` |
 *
 * A caller reaching the edit fields has to `page.click` `-expand` and then
 * `-edit` first, and re-run `page.find_elements` after each: those controls
 * genuinely do not exist in the DOM until then, and this component owns that
 * state privately. That sequencing is the honest shape of the card, not a
 * limitation of the markup.
 */
export function SourceConfigItemCard<TSource extends SourceConfigItem>({ useItemCardEditHook = useItemCardEdit, ...props }: SourceConfigItemCardProps<TSource> & { useItemCardEditHook?: typeof useItemCardEdit }) {
  const { source, fieldSpecs, agentHandle } = props;
  const [expanded, setExpanded] = useState(false);
  const edit = useItemCardEditHook(props);
  const label = sourceDisplayLabel({ source, fieldSpecs });

  return (
    <article
      className={`jini-ui-source-config-item-card${expanded ? ' is-expanded' : ''}`}
      data-testid="source-config-item-card"
      {...agentHandleProps({}, { base: agentHandle, role: 'region', label })}
    >
      <div className="jini-ui-source-config-item-card-head">
        <ItemCardEnabledToggle {...props} label={label} />
        <ItemCardSummary {...props} label={label} expanded={expanded} onToggle={() => setExpanded((current) => !current)} />
        <ItemCardActions {...props} label={label} />
      </div>

      {expanded ? <ItemCardBody {...props} label={label} edit={edit} /> : null}
    </article>
  );
}

type ItemCardPartProps<TSource extends SourceConfigItem> = SourceConfigItemCardProps<TSource> & { label: string };

function isAnyActionPending({ removing, refreshing, settingTrust, updating }: SourceConfigItemCardProps<SourceConfigItem>): boolean {
  return removing || refreshing || settingTrust || updating;
}

/** Always visible (no expand needed) — but only when the source declares `enabled` at all and the host can update it. */
function ItemCardEnabledToggle<TSource extends SourceConfigItem>({ source, capabilities, updating, onUpdate, agentHandle, label, useTHook = useT }: ItemCardPartProps<TSource> & { useTHook?: typeof useT }) {
  const t = useTHook();
  if (source.enabled === undefined || !capabilities.canUpdate) return null;
  const enabledLabel = t('Enable {name}', { name: label });
  return (
    <label className="jini-ui-source-config-item-card-enabled-toggle" title={source.enabled ? t('Enabled') : t('Disabled')}>
      <input
        type="checkbox"
        checked={source.enabled}
        disabled={updating}
        aria-label={enabledLabel}
        {...agentHandleProps({}, { base: agentHandle, role: 'checkbox', label: enabledLabel, action: 'enabled' })}
        onChange={(event) => onUpdate({ enabled: event.target.checked })}
      />
    </label>
  );
}

function ItemCardSummary<TSource extends SourceConfigItem>({
  source,
  trustOptions,
  agentHandle,
  label,
  expanded,
  onToggle,
  useTHook = useT,
}: ItemCardPartProps<TSource> & { expanded: boolean; onToggle: () => void } & { useTHook?: typeof useT }) {
  const t = useTHook();
  const trustOption = trustOptions?.find((option) => option.value === source.trust);
  return (
    <button
      type="button"
      className="jini-source-config-item-card-summary"
      {...agentHandleProps({}, { base: agentHandle,
        role: 'button',
        // Stable ontology, so it must not read "Collapse" once expanded — see `agent-handles.ts`.
        label: t('Show or hide details for {name}', { name: label }),
        action: 'expand',
      })}
      onClick={onToggle}
      aria-expanded={expanded}
    >
      <span className="jini-ui-source-config-item-card-label">{label}</span>
      {source.trust ? <span className="jini-source-config-item-card-trust-badge">{t(trustOption?.label ?? source.trust)}</span> : null}
    </button>
  );
}

/** The trust selector (capability- and options-gated), Refresh (capability-gated) and the always-present Remove. */
function ItemCardActions<TSource extends SourceConfigItem>({ useTHook = useT, ...props }: ItemCardPartProps<TSource> & { useTHook?: typeof useT }) {
  const { capabilities, refreshing, removing, onRefresh, onRemove, agentHandle } = props;
  const t = useTHook();
  const anyActionPending = isAnyActionPending(props);
  return (
    <div className="jini-ui-source-config-item-card-actions">
      <ItemCardTrustSelect {...props} />
      {capabilities.canRefresh ? (
        <button
          type="button"
          {...agentHandleProps({}, { base: agentHandle, role: 'button', label: t('Refresh'), action: 'refresh' })}
          onClick={onRefresh}
          disabled={anyActionPending}
        >
          {refreshing ? t('Refreshing…') : t('Refresh')}
        </button>
      ) : null}
      <button
        type="button"
        className="jini-source-config-item-card-remove"
        {...agentHandleProps({}, { base: agentHandle, role: 'button', label: t('Remove'), action: 'remove' })}
        onClick={onRemove}
        disabled={anyActionPending}
      >
        {removing ? t('Removing…') : t('Remove')}
      </button>
    </div>
  );
}

function ItemCardTrustSelect<TSource extends SourceConfigItem>({ useTHook = useT, ...props }: ItemCardPartProps<TSource> & { useTHook?: typeof useT }) {
  const t = useTHook();
  // Narrow on `props` itself (not a destructured copy) so the non-empty `trustOptions` check also
  // proves `onTrustChange` present — the `SourceTrustSelectorProps` union binds the two.
  if (!props.capabilities.canSetTrust || !props.trustOptions || props.trustOptions.length === 0) return null;
  const { source, trustOptions, settingTrust, onTrustChange, agentHandle, label } = props;
  const trustLabel = t('Trust level for {name}', { name: label });
  return (
    <select
      value={source.trust ?? ''}
      disabled={settingTrust}
      aria-label={trustLabel}
      {...agentHandleProps({}, { base: agentHandle, role: 'field', label: trustLabel, action: 'trust' })}
      onChange={(event) => onTrustChange(event.target.value)}
    >
      <SourceConfigTrustOptions trust={source.trust} trustOptions={trustOptions} />
    </select>
  );
}

type ItemCardEdit = ReturnType<typeof useItemCardEdit>;

/** The private expand-to-edit draft: label + fields, seeded from the source each time editing starts. */
function useItemCardEdit<TSource extends SourceConfigItem>({ source, fieldSpecs, onUpdate }: SourceConfigItemCardProps<TSource>) {
  const [editing, setEditing] = useState(false);
  const [editLabel, setEditLabel] = useState('');
  const [editFields, setEditFields] = useState<SourceFieldValues>({});
  /** Errors stay hidden until the operator actually tries to save, matching the add form's `submitAttempted`. */
  const [saveAttempted, setSaveAttempted] = useState(false);

  // The SAME validation the add form runs (`useSourceConfigAddForm`). The edit
  // path used to run none at all — not even the required-field check — so a
  // source added through a validated form could be edited into a state the form
  // would have refused to create, straight through `port.updateSource`.
  const editValidation = validateSourceDraft({ fieldSpecs, values: editFields });

  const startEditing = () => {
    setEditLabel(source.label ?? '');
    setEditFields({ ...source.fields });
    setSaveAttempted(false);
    setEditing(true);
  };
  const cancelEditing = () => {
    setSaveAttempted(false);
    setEditing(false);
  };
  const saveEditing = () => {
    setSaveAttempted(true);
    if (!editValidation.ok) return;
    onUpdate({ label: editLabel, fields: editFields });
    setSaveAttempted(false);
    setEditing(false);
  };
  const setEditField = (key: string, value: string) => setEditFields((current) => ({ ...current, [key]: value }));

  return { editing, editLabel, setEditLabel, editFields, setEditField, saveAttempted, editValidation, startEditing, cancelEditing, saveEditing };
}

/** The expanded body: the Edit/Save/Cancel toggle, the editable or read-only fields, and the test control. */
function ItemCardBody<TSource extends SourceConfigItem>(props: ItemCardPartProps<TSource> & { edit: ItemCardEdit }) {
  const { capabilities, testing, testResult, onTest, agentHandle, edit } = props;
  const testResultProps = testResult ? { result: testResult } : {};
  const testHandleProps = agentHandle ? { agentHandle: agentSubHandle({ base: agentHandle, action: 'test' }) } : {};
  return (
    <div className="jini-source-config-item-card-body">
      {capabilities.canUpdate ? <ItemCardEditToggle {...props} edit={edit} /> : null}
      {edit.editing ? <ItemCardEditFields {...props} edit={edit} /> : <ItemCardReadOnlyFields {...props} />}
      {capabilities.canTest ? (
        <SourceConfigTestControl
          running={testing}
          disabled={isAnyActionPending(props)}
          onTest={onTest}
          {...testResultProps}
          {...testHandleProps}
        />
      ) : null}
    </div>
  );
}

function ItemCardEditToggle<TSource extends SourceConfigItem>({ useTHook = useT, ...props }: ItemCardPartProps<TSource> & { edit: ItemCardEdit } & { useTHook?: typeof useT }) {
  const { updating, agentHandle, edit } = props;
  const t = useTHook();
  return (
    <div className="jini-source-config-item-card-edit-toggle">
      {!edit.editing ? (
        <button
          type="button"
          {...agentHandleProps({}, { base: agentHandle, role: 'button', label: t('Edit'), action: 'edit' })}
          onClick={edit.startEditing}
          disabled={isAnyActionPending(props)}
        >
          {t('Edit')}
        </button>
      ) : (
        <>
          <button
            type="button"
            {...agentHandleProps({}, { base: agentHandle, role: 'button', label: t('Save'), action: 'save' })}
            onClick={edit.saveEditing}
            disabled={updating || (edit.saveAttempted && !edit.editValidation.ok)}
          >
            {t('Save')}
          </button>
          <button
            type="button"
            {...agentHandleProps({}, { base: agentHandle, role: 'button', label: t('Cancel'), action: 'cancel' })}
            onClick={edit.cancelEditing}
            disabled={updating}
          >
            {t('Cancel')}
          </button>
        </>
      )}
    </div>
  );
}

function ItemCardEditFields<TSource extends SourceConfigItem>({ source, fieldSpecs, agentHandle, label, edit, useTHook = useT }: ItemCardPartProps<TSource> & { edit: ItemCardEdit } & { useTHook?: typeof useT }) {
  const t = useTHook();
  return (
    <div className="jini-source-config-item-card-edit-fields">
      <label className="jini-ui-source-config-field" htmlFor={`source-config-item-card-${source.id}-label`}>
        <span className="jini-ui-source-config-field-label">{t('Label')}</span>
        <input
          id={`source-config-item-card-${source.id}-label`}
          type="text"
          value={edit.editLabel}
          placeholder={label}
          {...agentHandleProps({}, { base: agentHandle, role: 'field', label: t('Label'), action: 'label' })}
          onChange={(event) => edit.setEditLabel(event.target.value)}
        />
      </label>
      {fieldSpecs.map((spec) => {
        // Same `{label}`-template wrapping the add form uses — `rules.ts`
        // stays hook-free and returns i18n templates, not sentences.
        const issue = edit.saveAttempted ? issueForField({ validation: edit.editValidation, fieldKey: spec.key }) : undefined;
        return (
          <SourceConfigField
            key={spec.key}
            spec={spec}
            value={edit.editFields[spec.key] ?? ''}
            idPrefix={`source-config-item-card-${source.id}-field`}
            {...(issue ? { error: t(issue.message, { label: t(spec.label) }) } : {})}
            {...(agentHandle ? { agentHandle: sourceConfigFieldHandle({ base: agentHandle, fieldKey: spec.key }) } : {})}
            onChange={(value) => edit.setEditField(spec.key, value)}
          />
        );
      })}
    </div>
  );
}

function ItemCardReadOnlyFields<TSource extends SourceConfigItem>({ source, fieldSpecs, useTHook = useT }: SourceConfigItemCardProps<TSource> & { useTHook?: typeof useT }) {
  const t = useTHook();
  return (
    <dl className="jini-source-config-item-card-fields">
      {fieldSpecs.map((spec) => (
        <div key={spec.key} className="jini-source-config-item-card-field">
          <dt>{t(spec.label)}</dt>
          <dd>{maskFieldValue({ kind: spec.kind, value: source.fields[spec.key] ?? '' })}</dd>
        </div>
      ))}
    </dl>
  );
}
