/**
 * @file What the last connection check found, per saved server.
 *
 * The meaning of each outcome is `@jini-ai/mcp`'s probe's own (sign-in rejected, timed out,
 * unreachable, or a local launch that failed with a redacted reason). Results live in memory only:
 * a running or past check is never written to the store.
 */

import type { ExternalMcpProbeResult } from '@jini-ai/mcp/federation/hosted';
import type { InstalledConnector } from '../ports/index.js';

/** Probes one saved server; a host binds `probeExternalMcpServer` here. */
export type CheckConnectorConnection = (input: { readonly serverId: string }) => Promise<ExternalMcpProbeResult>;

type Verdict = Pick<InstalledConnector, 'status' | 'reason' | 'code'>;
type ProbeFailure = Extract<ExternalMcpProbeResult, { ok: false }>['failure'];

const TIMED_OUT: Verdict = { status: 'offline', reason: 'The server did not answer in time.', code: 'MCP_TIMEOUT' };
const UNREACHABLE: Verdict = { status: 'offline', reason: 'The server could not be reached.', code: 'MCP_SERVER_UNREACHABLE' };

function broken(reason: string): Verdict {
  return { status: 'error', reason, code: 'MCP_SERVER_UNREACHABLE' };
}

// `undefined` means the check says nothing the stored row does not already say.
function verdictOf(failure: ProbeFailure): Verdict | undefined {
  switch (failure.kind) {
    case 'auth':
    case 'reauth_required':
      return { status: 'needs_auth' };
    case 'timeout':
      return TIMED_OUT;
    case 'unreachable':
      return UNREACHABLE;
    case 'stdio_failure':
      return failure.timeout ? TIMED_OUT : broken(failure.reason);
    case 'unresolved':
      return broken(failure.reason ?? "This server's connection could not be resolved.");
    default:
      return undefined;
  }
}

export function createConnectionChecks() {
  // Keep the last verdict while checks overlap. Only the latest check may replace it.
  const found = new Map<string, Verdict>();
  const running = new Map<string, symbol>();
  return {
    async run(serverId: string, check: CheckConnectorConnection): Promise<void> {
      const attempt = Symbol();
      running.set(serverId, attempt);
      try {
        const result = await check({ serverId });
        if (running.get(serverId) !== attempt) return;
        const verdict = result.ok ? undefined : verdictOf(result.failure);
        if (verdict === undefined) found.delete(serverId);
        else found.set(serverId, verdict);
      } catch (error) {
        if (running.get(serverId) === attempt && !found.has(serverId)) {
          found.set(serverId, broken('The connection check could not finish.'));
        }
        throw error;
      } finally {
        if (running.get(serverId) === attempt) running.delete(serverId);
      }
    },
    /** A switched-off or signed-out row says more than any earlier check. */
    apply(serverId: string, stored: InstalledConnector['status']): Verdict {
      if (stored !== 'connected') return { status: stored };
      if (running.has(serverId)) return { status: 'checking' };
      return found.get(serverId) ?? { status: stored };
    },
    rejected: (serverId: string): boolean => found.get(serverId)?.status === 'needs_auth',
    forget(serverId: string): void {
      running.delete(serverId);
      found.delete(serverId);
    },
  };
}
