import { createRoot } from 'react-dom/client';
import { ChatPane, type ChatPaneComposerHandle } from '@jini-ai/chat/react';
import { PushToTalkMicButton, useComposerVoiceInput } from '../../../packages/voice/src/react/index.js';
import { createFakeVoiceSource } from '../../../packages/voice/src/testing/fake-voice-source.js';
import { HostProviders } from '../src/host-providers.js';
import { createDaemonChatTransport } from '../src/daemon-transport.js';
import { PLAYGROUND_DAEMON_CHAT_PANE_PROPS } from '../src/daemon-chat-pane-props.js';

const mode = new URLSearchParams(location.search).get('mode');
const source = createFakeVoiceSource({
  transcript: 'dictated words',
  neverOpens: mode === 'stuck',
  ...(mode === 'denied' ? { failWith: 'microphone-access-denied' as const } : {}),
});
const transport = createDaemonChatTransport();

function VoiceComposer() {
  const { composerHandle, insertTranscript } = useComposerVoiceInput<ChatPaneComposerHandle>();
  return <ChatPane {...PLAYGROUND_DAEMON_CHAT_PANE_PROPS} title="Voice" transport={transport}
    initialSelection={{ agentId: 'codex' }} composerHandle={composerHandle}
    leadingAccessory={<PushToTalkMicButton source={source} onTranscript={insertTranscript} startTimeoutMs={500} />} />;
}

createRoot(document.getElementById('root')!).render(<HostProviders><VoiceComposer /></HostProviders>);
