import { useMemo } from 'react';
import { createAssistantTransportClient, type AssistantTransportOptions, type AssistantTransportPorts } from '../../../../core/assistant-client/transport.js';
import type { ChatTransport } from '../../../../core/transport.js';

export interface ChatPaneTransportInput {
  transport?: ChatTransport | undefined;
  assistantTransportPorts?: AssistantTransportPorts | undefined;
  assistantTransportOptions?: AssistantTransportOptions | undefined;
}

/** Build the default AG-UI transport once per host binding, preserving in-flight runs on render. */
export function useChatPaneTransport(
  { transport, assistantTransportPorts, assistantTransportOptions }: ChatPaneTransportInput, _optional = {},
): ChatTransport {
  return useMemo(() => {
    if (transport) return transport;
    if (!assistantTransportPorts) throw new Error('ChatPane requires assistantTransportPorts or an explicit transport');
    return createAssistantTransportClient({ ports: assistantTransportPorts }).createAssistantTransport({
      ...(assistantTransportOptions ? { options: assistantTransportOptions } : {}),
    });
  }, [transport, assistantTransportPorts, assistantTransportOptions]);
}
