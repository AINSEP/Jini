// Host-controlled reference panel: the saved view is empty; the How view explains its flags.
import type { ComponentProps, CSSProperties } from 'react';
import { agentHandleProps, agentSubHandle } from '@jini-ai/core/agent-handles';
import { Icon } from '../../../../react/components/Icon.js';
import { useT } from '../../../i18n/index.js';
import { MemoryHowPanel } from './MemoryHowPanel.js';
import { MemoryList } from './MemoryList.js';
/** The two host-controlled views of the Memory reference panel. */
export type MemoryTopTab = 'memories' | 'how';

export interface MemorySettingsPanelProps {
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  topTab: MemoryTopTab;
  onTopTabChange: (tab: MemoryTopTab) => void;
  howItWorks: ComponentProps<typeof MemoryHowPanel>;
  /** Controls and both body panels derive their agent handles from this base. */
  agentHandle?: string;
  useTHook?: typeof useT;
}

type HeaderProps = Pick<MemorySettingsPanelProps, 'enabled' | 'onToggleEnabled' | 'topTab' | 'onTopTabChange' | 'agentHandle'> & {
  t: ReturnType<typeof useT>;
};

function MemoryViewSwitch({ topTab, onTopTabChange, agentHandle, t }: HeaderProps) {
  const tabs = [{ value: 'memories', label: 'Memories' }, { value: 'how', label: 'How it works' }] as const;
  return (
    <div className="jini-seg-control jini-ui-memory-panel-seg" role="tablist" aria-label={t('Memory view')} style={{ '--seg-cols': 2 } as CSSProperties}>
      {tabs.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={topTab === value}
          className={'jini-seg-btn' + (topTab === value ? ' active' : '')}
          onClick={() => onTopTabChange(value)}
          {...agentHandleProps({}, { base: agentHandle, action: `view-${value}`, role: 'button', label: t(label) })}
        >
          <span className="jini-seg-title">{t(label)}</span>
        </button>
      ))}
    </div>
  );
}

function MemoryEditorButtons({ agentHandle, t }: { agentHandle: string | undefined; t: ReturnType<typeof useT> }) {
  // The host supplies no editor controller; keep its disabled, named reference controls.
  return (
    <>
      <button type="button" className="jini-ui-memory-icon-btn" disabled aria-label={t('Add memory')} title={t('Add memory')}
        {...agentHandleProps({}, { base: agentHandle, action: 'add', role: 'button', label: t('Add memory') })}>
        <Icon name="plus" size={14} />
      </button>
      <button type="button" className="jini-ui-memory-icon-btn" disabled aria-label={t('Advanced')} title={t('Advanced')}
        {...agentHandleProps({}, { base: agentHandle, action: 'advanced', role: 'button', label: t('Advanced') })}>
        <Icon name="settings" size={14} />
      </button>
    </>
  );
}

function MemoryHeader(props: HeaderProps) {
  const { enabled, onToggleEnabled, agentHandle, t } = props;
  return (
    <section className="jini-ui-memory-panel-head-card">
      <div className="jini-ui-memory-panel-head-copy">
        <h4>{t('Memory')}</h4>
        <p className="hint">{t('Control whether saved facts, preferences, and project context are reused in future chats.')}</p>
      </div>
      <div className="jini-ui-memory-panel-head-controls">
        <MemoryViewSwitch {...props} />
        <MemoryEditorButtons agentHandle={agentHandle} t={t} />
        <label className="jini-ui-toggle-switch memory-panel-master-toggle" title={enabled ? t('On') : t('Off')}>
          <input type="checkbox" aria-label={t('Enable memory')} checked={enabled}
            onChange={(event) => onToggleEnabled(event.target.checked)}
            {...agentHandleProps({}, { base: agentHandle, action: 'enabled', role: 'checkbox', label: t('Enable memory') })} />
          <span className="jini-ui-toggle-slider" />
        </label>
      </div>
    </section>
  );
}

export function MemorySettingsPanel({ useTHook = useT, ...props }: MemorySettingsPanelProps) {
  const t = useTHook();
  const { topTab, howItWorks, agentHandle } = props;
  const savedHandleProps = agentHandle ? { agentHandle: agentSubHandle({ base: agentHandle, action: 'saved' }) } : {};
  const howHandleProps = agentHandle ? { agentHandle: agentSubHandle({ base: agentHandle, action: 'how' }) } : {};
  return (
    <div className="jini-ui-memory-settings-panel">
      <MemoryHeader {...props} t={t} />
      {topTab === 'memories' ? <MemoryList {...savedHandleProps} /> : <MemoryHowPanel {...howItWorks} {...howHandleProps} />}
    </div>
  );
}
