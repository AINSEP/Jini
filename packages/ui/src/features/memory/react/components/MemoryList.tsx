// The settings host is a display-only reference with no entries or extraction controller.
import { agentHandleProps } from '@jini-ai/core/agent-handles';
import { useT } from '../../../i18n/index.js';

export function MemoryList({ agentHandle, useTHook = useT }: { agentHandle?: string; useTHook?: typeof useT }) {
  const t = useTHook();
  return (
    <section className="settings-section jini-ui-settings-section-card jini-ui-memory-records-section">
      <div className="jini-ui-memory-management-panel">
        <div className="jini-ui-memory-subsection-head">
          <div>
            <h4>{t('Saved memory')}</h4>
            <p className="hint">{t('Saved facts, preferences, and project context available to future chats.')}</p>
          </div>
          <div className="jini-memory-management-counts">
            <span className="jini-ui-memory-source-badge">0 {t('saved')}</span>
          </div>
        </div>
        <div className="jini-library-toolbar jini-is-row">
          <div className="jini-library-filters">
            <button
              type="button"
              className="filter-pill active"
              {...agentHandleProps({}, { base: agentHandle, action: 'filter-all', role: 'button', label: t('All') })}
            >
              {t('All')}<span className="jini-filter-pill-count">0</span>
            </button>
          </div>
          <div className="jini-memory-management-actions" />
        </div>
        <div className="jini-ui-library-content memory-unified-list">
          <div className="jini-library-empty">
            <p className="jini-library-empty-title">{t('No saved memories yet')}</p>
            <p className="jini-library-empty-hint">
              {t('Tell the assistant a fact in chat — e.g.')} <code>{t('I prefer dark mode')}</code>{' '}
              {t('— and it will be saved here automatically.')}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
