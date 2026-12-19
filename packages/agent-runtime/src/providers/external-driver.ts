import { randomBytes, randomUUID } from 'node:crypto';
import { once, addAbortListener } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProviderChatMessage, ProviderToolDescriptor, ProviderToolResult } from './tool-turn-types.js';
import { handleDriverRequest, type PendingTurn } from './external-driver-http.js';
import { ExternalDriverError, type ExternalDriverReply } from './external-driver-protocol.js';

export { ExternalDriverError } from './external-driver-protocol.js';
export type { ExternalDriverErrorCode, ExternalDriverReply, ExternalDriverToolCall } from './external-driver-protocol.js';
export { createExternalDriverClient } from './external-driver-client.js';
export type { ExternalDriverClient, ExternalDriverConnection } from './external-driver-client.js';

export interface ExternalDriverToolResult extends ProviderToolResult {
  readonly name: string;
  readonly turnId: string;
  /** Zero-based position of the corresponding call in its reply. */
  readonly callIndex: number;
}

export interface ExternalDriverTurnInput {
  readonly system?: string;
  readonly messages: readonly ProviderChatMessage[];
  readonly tools: readonly ProviderToolDescriptor[];
  readonly previousToolResults?: readonly ExternalDriverToolResult[];
}

export interface ExternalDriverTurn extends ExternalDriverTurnInput {
  readonly turnId: string;
}

export interface ExternalDriverTurnResult {
  readonly turnId: string;
  readonly reply: ExternalDriverReply;
}

export interface ExternalDriverRun {
  readonly url: string;
  readonly token: string;
  /** Request one model response. The host owns tool execution and supplies results on the next call. */
  requestTurn(input: ExternalDriverTurnInput, options?: { signal?: AbortSignal }): Promise<ExternalDriverTurnResult>;
  close(): Promise<void>;
}

class TurnSlot {
  pending: PendingTurn | undefined;
  closed = false;

  constructor(private readonly timeoutMs: number) {}

  async request(input: ExternalDriverTurnInput, signal?: AbortSignal): Promise<ExternalDriverTurnResult> {
    // Keep exactly one advertised request. Parallel callers cannot replace each other's turn.
    if (this.closed) throw new ExternalDriverError('closed');
    if (this.pending) throw new ExternalDriverError('busy');
    if (signal?.aborted) throw new ExternalDriverError('cancelled');

    const turnId = randomUUID();
    const body = JSON.stringify({ ...input, turnId } satisfies ExternalDriverTurn);
    return new Promise((resolve, reject) => {
      const finish = () => {
        this.pending = undefined;
        clearTimeout(timeout);
        abort?.[Symbol.dispose]();
      };
      const fail = (error: ExternalDriverError) => {
        finish();
        reject(error);
      };
      const timeout = setTimeout(() => fail(new ExternalDriverError('timeout')), this.timeoutMs);
      const abort = signal && addAbortListener(signal, () => fail(new ExternalDriverError('cancelled')));
      this.pending = { turnId, body, fail, fulfill: reply => { finish(); resolve({ turnId, reply }); } };
    });
  }

  close(): void {
    this.closed = true;
    this.pending?.fail(new ExternalDriverError('closed'));
  }
}

/** Start an ephemeral IPv4 loopback listener for one host-owned chat run. */
export async function startExternalDriverRun({ turnTimeoutMs = 30_000 }: { turnTimeoutMs?: number } = {}): Promise<ExternalDriverRun> {
  // Node clamps out-of-range timers to 1 ms, which would silently change the configured deadline.
  if (!Number.isInteger(turnTimeoutMs) || turnTimeoutMs < 1 || turnTimeoutMs > 2_147_483_647) {
    throw new RangeError('turnTimeoutMs must be an integer from 1 to 2147483647');
  }

  const host = '127.0.0.1';
  const token = randomBytes(32).toString('hex');
  const turns = new TurnSlot(turnTimeoutMs);
  const server = createServer({ requestTimeout: turnTimeoutMs, connectionsCheckingInterval: 1000 }, (req, res) => {
    void handleDriverRequest({ req, res, token, host: `${host}:${req.socket.localPort}`, turns });
  });
  server.listen(0, host);
  await once(server, 'listening');
  const authority = `${host}:${(server.address() as AddressInfo).port}`;

  let closing: Promise<void> | undefined;
  return {
    url: `http://${authority}`,
    token,
    requestTurn: (input, options) => turns.request(input, options?.signal),
    close: () => closing ??= new Promise<void>(resolve => {
      turns.close();
      server.close(() => resolve());
      // A driver can leave a body upload unfinished. Closing a run must also drop active sockets.
      server.closeAllConnections();
    }),
  };
}
