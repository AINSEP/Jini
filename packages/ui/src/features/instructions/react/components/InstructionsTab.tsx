import { agentHandleProps } from '@jini-ai/core/agent-handles';
import { useT } from '../../../i18n/index.js';
import type { SaveState } from '../../../panel-kit/hooks/settings-slice.helpers.js';

export interface InstructionsTabProps {
  value: string;
  /**
   * Fires on every keystroke with the raw textarea value, except an
   * all-empty textarea reports `undefined` rather than `''` — matching the
   * origin's `event.target.value || undefined` collapse (`SettingsDialog.tsx`
   * `customInstructions: event.target.value || undefined`), so a host
   * persisting straight through to a nullable `customInstructions?: string`
   * field never stores a distinguishable "empty string" state.
   */
  onChange: (value: string | undefined) => void;
  /** The persistence layer's current status for this field. */
  saveStatus?: SaveState["status"] | undefined;
  title?: string;
  description?: string;
  placeholder?: string;
  rows?: number;
  maxLength?: number;
  /** This tab's own agent handle — see other tabs' `agentHandle` doc for the split. */
  agentHandle?: string;
  useTHook?: typeof useT;
}

const SAVE_STATUS_COPY = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Could not save instructions.',
} as const;

/**
 * A plain textarea bound to a free-text "custom instructions" string.
 * Origin: the inline `instructions` tab body in `SettingsDialog.tsx` —
 * GENERIC, the simplest tab in the whole sweep (no state beyond the bound
 * value, no side effects); it also announces the host's save status.
 */
export function InstructionsTab({
  value,
  onChange,
  saveStatus,
  title,
  description,
  placeholder,
  rows = 5,
  maxLength = 5000,
  agentHandle,
  useTHook = useT,
}: InstructionsTabProps) {
  const t = useTHook();
  const resolvedTitle = title ?? t('Custom instructions');
  const resolvedDescription =
    description ?? t('Extra instructions applied to every conversation, in addition to any per-project instructions.');
  const resolvedPlaceholder = placeholder ?? t('e.g. Always respond concisely and avoid unnecessary caveats.');

  return (
    <section className="jini-settings-section jini-settings-section-card jini-instructions-section">
      <div className="jini-field-block jini-instructions-card">
        <div className="jini-block-head">
          <div>
            <h4>{resolvedTitle}</h4>
            <p className="jini-hint">{resolvedDescription}</p>
          </div>
        </div>
        <textarea
          className="jini-custom-instructions-input jini-instructions-input"
          rows={rows}
          maxLength={maxLength}
          placeholder={resolvedPlaceholder}
          aria-label={resolvedTitle}
          value={value}
          onChange={(event) => onChange(event.target.value || undefined)}
          {...agentHandleProps({}, { base: agentHandle, ...({ role: 'field', label: resolvedTitle }) })}
        />
        {saveStatus !== undefined && (
          <p className="jini-hint" role="status" aria-atomic="true">
            {saveStatus === 'idle' ? '' : t(SAVE_STATUS_COPY[saveStatus])}
          </p>
        )}
      </div>
    </section>
  );
}
