import { isNonArrayRecord } from '@jini-ai/core/records';
import { META_TOOLS } from '../command-meta.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpTransportLike } from '../ports.js';

// SDK HTTP classes explicitly permit undefined optional callbacks while Transport omits it.
// Normalize that upstream declaration mismatch here, keeping casts out of embeddings.
type SdkTransportInput = Pick<Transport, 'start' | 'send' | 'close'> & {
  onmessage?: Transport['onmessage'];
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];
};

const sdkTransports = new WeakMap<McpTransportLike, Transport>();

/** Internal boundary adapter; SDK callbacks keep their native signature behind the port. */
export function adaptSdkTransport({ transport: sdk }: { transport: SdkTransportInput }, _optional: Record<string, never> = {}): McpTransportLike {
  const transport: McpTransportLike = {
    get onmessage(): McpTransportLike['onmessage'] {
      const handler = sdk.onmessage;
      return handler ? ({ message }) => handler(message as Parameters<NonNullable<typeof handler>>[0]) : undefined;
    },
    set onmessage(handler) {
      if (handler) sdk.onmessage = (message) => handler({ message });
      else delete sdk.onmessage;
    },
    get onclose() { return sdk.onclose; },
    set onclose(handler) {
      if (handler) sdk.onclose = handler;
      else delete sdk.onclose;
    },
    close: (_required) => sdk.close(),
  };
  sdkTransports.set(transport, sdk as Transport);
  return transport;
}

/** Resolves adapters to the underlying SDK transport; host ports stay structurally usable. */
export function resolveSdkTransport({ transport }: { transport: McpTransportLike }, _optional: Record<string, never> = {}): Transport {
  return (sdkTransports.get(transport) ?? transport) as Transport;
}


/** Let the gateway report a shape error for string arguments before the SDK rejects the request. */
export function acceptEncodedDelegatedArguments({ transport }: { transport: Transport }): Transport {
  const start = transport.start.bind(transport);
  transport.start = () => {
    // The SDK sets onmessage before opening the transport. Keep its message metadata intact.
    transport.start = start;
    const dispatch = transport.onmessage;
    transport.onmessage = (message, extra) => dispatch?.(wrapEncodedArguments({ message }), extra);
    return start();
  };
  return transport;
}

function wrapEncodedArguments({ message }: { message: Parameters<NonNullable<Transport['onmessage']>>[0] }): typeof message {
  if (!('method' in message) || message.method !== 'tools/call') return message;
  const params = { value: message.params };
  if (!isNonArrayRecord(params) || typeof params.value.arguments !== 'string') return message;
  const { name, arguments: encoded } = params.value;
  if (name !== META_TOOLS.execute && name !== META_TOOLS.executeReadonly) return message;
  return { ...message, params: { ...params.value, arguments: { arguments: encoded } } };
}
