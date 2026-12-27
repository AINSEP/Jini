import { computerThumbnail, type ComputerAuditPort } from './audit.js';
import type { ComputerTarget } from './contracts.js';
import { dispatchComputerTool, type SessionTool } from './dispatch.js';
import { ComputerUseRefusal } from './errors.js';
import type { ComputerControls, ComputerRunScope, ComputerSession } from './session-state.js';
import { computerTools } from './tools.js';

export type ComputerCallDeps = {
  sessionOf: () => ComputerSession | undefined; assertEnabled: () => void; stop: (notice: string) => void;
  waitThroughProtectedScreens?: boolean;
  audit: ComputerAuditPort; controls?: ComputerControls | undefined; changed: () => void;
};

type CallRecord = { id: string; status: string; thumbnail: string | null };

function requestedAppName(session: ComputerSession | undefined, raw: unknown) {
  const app = (raw as { app?: unknown } | null)?.app;
  return typeof app === 'string' ? session?.apps.get(app)?.name ?? '' : '';
}

/** Input is never sent without a recorded thumbnail; only snapshot and wait_for survive a failed capture. */
function captureInto({ record, audit, session, operation, signal }: {
  record: CallRecord; audit: ComputerAuditPort; session: ComputerSession; operation: SessionTool; signal: AbortSignal;
}) {
  return async (target: ComputerTarget) => {
    try {
      record.thumbnail = computerThumbnail(await session.driver.screenshot(target, 200, signal));
      audit.finish(record.id, 'started', record.thumbnail);
    } catch (error) {
      if (!computerTools[operation].read || operation === 'read_clipboard' || operation === 'screenshot') throw error;
    }
  };
}

function lockRun(session: ComputerSession, run: ComputerRunScope | undefined) {
  run?.signal.throwIfAborted();
  // Wait for the current operation to drain before clearing its snapshot handles and transferring ownership.
  if (session.run?.signal.aborted) {
    session.run = undefined;
    session.snapshots.clear();
  }
  // The lifetime signal distinguishes separate runs even if the host reuses an ID.
  if (session.run && (session.run.id !== run?.id || session.run.signal !== run.signal)) {
    throw new Error('Another chat run holds desktop control.');
  }
  // Start the run with fresh element handles, even if the previous caller was unscoped.
  if (run && !session.run) {
    session.snapshots.clear();
    session.run = run;
  }
}

export function bindComputerCall({ sessionOf, assertEnabled, stop, audit, controls, changed, waitThroughProtectedScreens = false }: ComputerCallDeps) {
  let busy = false;

  async function perform({ record, session, operation, raw, callerSignal, approval }: {
    record: CallRecord; session: ComputerSession; operation: SessionTool; raw: unknown;
    callerSignal: AbortSignal; approval: unknown;
  }) {
    const signal = AbortSignal.any([callerSignal, session.controller.signal]);
    signal.throwIfAborted();
    const result = await dispatchComputerTool({
      session, signal, waitThroughProtectedScreens, approveClipboard: (lifetime) => controls!.approveClipboard(lifetime, approval),
      dispatched: () => { record.status = 'unverified'; audit.finish(record.id, record.status, record.thumbnail); },
      handoff: (reason) => {
        record.status = 'handoff';
        stop(reason);
        throw new Error(reason + ' Computer control has stopped.');
      },
      capture: captureInto({ record, audit, session, operation, signal }),
    }, operation, raw);
    signal.throwIfAborted();
    record.status = 'completed';
    return result;
  }

  return async (operation: SessionTool, raw: unknown, callerSignal: AbortSignal, approval?: unknown, run?: ComputerRunScope) => {
    const session = sessionOf();
    const record: CallRecord = { id: audit.start(operation, requestedAppName(session, raw)), status: 'refused', thumbnail: null };
    let locked = false;
    try {
      assertEnabled();
      if (!session || !controls) throw new ComputerUseRefusal();
      if (busy) throw new Error('One computer operation is already in progress.');
      callerSignal.throwIfAborted();
      lockRun(session, run);
      locked = busy = true;
      const signal = run ? AbortSignal.any([callerSignal, run.signal]) : callerSignal;
      return await perform({ record, session, operation, raw, callerSignal: signal, approval });
    } catch (error) {
      if (record.status === 'unverified' && sessionOf() === session) stop('The last input could not be verified. Check the target app before starting again.');
      throw error;
    } finally {
      if (locked) busy = false;
      audit.finish(record.id, record.status, record.thumbnail);
      changed();
    }
  };
}
