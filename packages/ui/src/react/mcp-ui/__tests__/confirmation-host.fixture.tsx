import { McpUiHost } from '../McpUiHost.js';
import { buildConfirmationSurface } from '../../../features/mcp-ui/surfaces/confirmation.js';
import { buildSandboxProxyDataUrl } from '../../../features/mcp-ui/sandbox-proxy.js';
import type { McpUiToolCall } from '@jini-ai/protocol/mcp-ui';

const toolName = 'fixture_confirm';
const title = 'Apply the fixture change?';
const confirmationToken = 'fixture-single-use';

export function confirmationFixture(onDecision: (decision: 'confirm' | 'cancel') => void) {
  let pending = true;
  const resource = buildConfirmationSurface({
    uri: 'ui://fixture/confirm/1',
    title,
    confirm: { label: 'Apply change', toolName, params: { decision: 'confirm', confirmationToken } },
    cancel: { label: 'Cancel', toolName, params: { decision: 'cancel', confirmationToken } },
  });

  return {
    resource,
    handle({ name, arguments: args }: McpUiToolCall) {
      const { decision } = args;
      // Bind the iframe to this single pending exchange, never to a general tool dispatcher.
      if (!pending || name !== toolName || args.confirmationToken !== confirmationToken
        || (decision !== 'confirm' && decision !== 'cancel')) {
        throw new Error('No pending confirmation for this request.');
      }
      pending = false;
      onDecision(decision);
      return { content: [{ type: 'text', text: 'Recorded' }] };
    },
  };
}

export function ConfirmationHostFixture({ origin, fixture, proxyUrl }: {
  origin: string; fixture: ReturnType<typeof confirmationFixture>; proxyUrl?: URL;
}) {
  return <McpUiHost
    title={title}
    html={fixture.resource.resource.text!}
    sandboxProxyUrl={proxyUrl ?? new URL(buildSandboxProxyDataUrl({ hostOrigin: origin }))}
    sessionKey={fixture.resource.resource.uri}
    onToolCall={fixture.handle}
  />;
}
