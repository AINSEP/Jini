import { createRoot } from 'react-dom/client';
import '../../../packages/voice/src/react/push-to-talk-mic-button.css';
import { Composer } from '../../../packages/chat/src/react/components/Composer.js';
import { useComposer } from '../../../packages/chat/src/react/hooks/useComposer.js';
import { AgentRuntimePicker } from '../../../packages/chat/src/react/features/chat-pane/components/AgentRuntimePicker.js';
import { CHAT_PANE_STYLES } from '../../../packages/chat/src/react/features/chat-pane/styles.js';
// The package entry, not ui's source: chat's picker reads the kit context from @jini-ai/ui's built module.
import { UiKitProvider, type UiKit } from '@jini-ai/ui/react-kit';
import { SecretInput, useOverlayContainer, useSecretReveal } from '../../../packages/ui-kit/src/react/index.js';

// Since @jini-ai/ui's kit slots (2026-11-16) the runtime picker's popover needs a UiKit at the root;
// bind the real ui-kit implementations, as a host does, so the hit-test sees the real overlay.
const uiKit = { components: { SecretInput }, hooks: { useOverlayContainer, useSecretReveal } } satisfies UiKit;

const longEffort = 'Extended reasoning with exhaustive verification and a second independent review';
const query = new URLSearchParams(location.search);
const reasoning = query.get('effort') === 'long' ? 'xhigh' : 'high';
const showMic = query.has('mic');

function Harness({ running }: { running: boolean }) {
  const composer = useComposer({ initialDraft: 'Create a new theme' });
  const record = (action: string) => {
    const output = document.getElementById(action)!;
    output.textContent = String(Number(output.textContent) + 1);
  };
  return <section className="jini-chat-pane" style={{ width: 320, height: 360 }}>
    <Composer composer={composer} running={running} attachmentPicker={{ onFiles: () => {} }}
      onSend={() => record(running ? 'follow-up' : 'sent')} onCancel={() => record('stopped')} slots={{
      footerLeadingAccessory: <>
        <button type="button">AdditionalAssetsForThisProject</button>
        {showMic && <button type="button" className="jini-push-to-talk" aria-label="Microphone" />}
      </>,
      footerAccessories: <AgentRuntimePicker agents={[{
        id: 'agent', name: 'Agent', available: true,
        models: [{ id: 'long', label: 'A long discovered model name' }],
        reasoningOptions: [{ id: 'default', label: 'Default' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: longEffort }],
      }]} value={{ agentId: 'agent', model: 'long', reasoning }} onChange={() => {}} />,
    }} />
    {running && <output id="follow-up">0</output>}
    <output id={running ? 'stopped' : 'sent'}>0</output>
  </section>;
}

createRoot(document.getElementById('root')!).render(<UiKitProvider kit={uiKit}>
  <style>{CHAT_PANE_STYLES}</style><Harness running={false} /><Harness running />
</UiKitProvider>);
