import { AGENT_BEHAVIOR_SWITCHES, type AgentBehaviorKey, type AgentBehaviorSettings } from '@jini-ai/core/settings';

export interface AgentBehaviorTabProps {
  values: AgentBehaviorSettings;
  onChange(input: { key: AgentBehaviorKey; value: boolean }): void;
  disabled?: boolean;
  t?: (label: string) => string;
}

/** Mount as the panel for an Agent behavior tab. The host supplies the user-scoped ledger binding. */
export function AgentBehaviorTab({ values, onChange, disabled, t = label => label }: AgentBehaviorTabProps) {
  return (
    <section className="jini-settings-privacy-toggles" aria-label={t('Agent behavior')}>
      {AGENT_BEHAVIOR_SWITCHES.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          role="switch"
          aria-checked={values[key]}
          disabled={disabled}
          className={values[key] ? 'jini-toggle-row on' : 'jini-toggle-row'}
          onClick={() => onChange({ key, value: !values[key] })}
        >
          <span className="jini-toggle-row-label">{t(label)}</span>
          <span className="jini-toggle-row-switch" aria-hidden="true" />
        </button>
      ))}
    </section>
  );
}
