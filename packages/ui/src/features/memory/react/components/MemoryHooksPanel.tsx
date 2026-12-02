// Pluggable-hooks panel — the toggles that wire the two-loop memory hooks to
// the config port's PATCH. The master `enabled` switch (owned by a host's
// section header) kills everything; these toggle the individual hooks while
// memory stays on:
//   - chatExtractionEnabled — sediment new facts from chat turns.
//   - profileEnabled        — inject the structured profile into the prompt.
//   - rewriteEnabled        — PRE: expand a short query into a task-brief card.
//   - verifyEnabled         — POST: self-verify against rules + emit scorecard.
//
// State lives in a host's config hook so optimistic-set + rollback can share
// the reload()/SSE wiring; this panel is presentational and calls the passed
// toggle callbacks. Folded into this slice from OD's separate
// `components/MemoryHooksPanel.tsx` (single consumer, `MemoryHowPanel`) — see
// `070311a07^:packages/ui/source-map.md` (section "features/memory/").
import { agentHandleProps } from '@jini-ai/core/agent-handles';
import { Icon, type IconName } from '../../../../react/components/Icon.js';
import { useT } from '../../../i18n/index.js';

import type { MemoryConfigFlagKey } from '../../rules.js';
export type { MemoryConfigFlagKey as MemoryHookKey } from '../../rules.js';

interface HookDef {
  key: MemoryConfigFlagKey;
  /** Kebab-case action name for this hook's own agent handle — `MemoryConfigFlagKey` itself is
   *  camelCase, which the `data-agent-*` grammar (lowercase + hyphens only) rejects. */
  action: string;
  icon: IconName;
  label: string;
  description: string;
}

const HOOKS: ReadonlyArray<HookDef> = [
  {
    key: 'profileEnabled',
    action: 'profile',
    icon: 'home',
    label: 'Profile injection',
    description: 'Include your saved profile in the prompt.',
  },
  {
    key: 'rewriteEnabled',
    action: 'rewrite',
    icon: 'sparkles',
    label: 'Query rewrite',
    description: 'Expand short requests into a fuller task brief first.',
  },
  {
    key: 'verifyEnabled',
    action: 'verify',
    icon: 'check',
    label: 'Self-verify',
    description: 'Check responses against saved rules and report a scorecard.',
  },
  {
    key: 'chatExtractionEnabled',
    action: 'chat-extraction',
    icon: 'history',
    label: 'Chat extraction',
    description: 'Learn new facts and preferences from chat turns.',
  },
];

export function MemoryHooksPanel({
  enabled,
  flags,
  onToggle,
  agentHandle,
  useTHook = useT,
}: {
  /** Master memory switch — when off, every hook toggle is disabled. */
  enabled: boolean;
  flags: Record<MemoryConfigFlagKey, boolean>;
  onToggle: (key: MemoryConfigFlagKey, next: boolean) => void;
  /** This panel's own agent handle — one distinct sub-handle per hook toggle. */
  agentHandle?: string;
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  return (
    <div className="jini-ui-memory-hooks-panel" data-testid="memory-hooks-panel">
      <div className="jini-ui-memory-hooks-panel-head">
        <span className="jini-ui-memory-hooks-panel-head-icon" aria-hidden="true">
          <Icon name="sliders" size={15} />
        </span>
        <div>
          <h4 className="jini-ui-memory-hooks-panel-title">{t('Memory hooks')}</h4>
          <p className="jini-ui-memory-hooks-panel-hint">
            {t('Fine-tune how memory is captured and used, without turning it off entirely.')}
          </p>
        </div>
      </div>
      <ul className="jini-ui-memory-hooks-panel-list">
        {HOOKS.map((hook) => (
          <li key={hook.key} className="jini-ui-memory-hooks-panel-row">
            <span className="jini-ui-memory-hooks-panel-row-icon" aria-hidden="true">
              <Icon name={hook.icon} size={14} />
            </span>
            <span className="jini-ui-memory-hooks-panel-row-copy">
              <span className="jini-ui-memory-hooks-panel-row-label">{t(hook.label)}</span>
              <small className="jini-ui-memory-hooks-panel-row-desc">{t(hook.description)}</small>
            </span>
            <label className="jini-ui-memory-hooks-panel-toggle" title={t(hook.label)}>
              <span className="jini-ui-toggle-switch jini-ui-toggle-switch-sm">
                <input
                  type="checkbox"
                  // aria-label belongs on the input itself — the visible label
                  // text is just the slider spans, so without this the checkbox
                  // has no accessible name for screen readers / role queries.
                  aria-label={t(hook.label)}
                  checked={flags[hook.key]}
                  disabled={!enabled}
                  onChange={(e) => onToggle(hook.key, e.target.checked)}
                  {...agentHandleProps({}, { base: agentHandle, ...({ action: `hook-${hook.action}`, role: 'checkbox', label: t(hook.label) }) })}
                />
                <span className="jini-ui-toggle-slider" />
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
