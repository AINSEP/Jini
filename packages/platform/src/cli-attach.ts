import type { TerminalService, TerminalSseSink } from '@jini-ai/core/contracts/runtime';

/** Replay a CLI terminal from the given event cursor and detach without stopping the process. */
export function attachCliSession({ service, id, sink }: {
  service: Pick<TerminalService, 'attach' | 'detach'>; id: string; sink: TerminalSseSink;
}, { lastEventId = 0 }: { lastEventId?: number } = {}) {
  const status = service.attach(id, lastEventId, sink);
  let attached = status === 'attached';
  return {
    status,
    dispose() {
      if (attached) service.detach(id, sink);
      attached = false;
    },
  };
}
