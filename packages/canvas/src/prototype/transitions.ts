import type { CanvasFlowTransition } from '../contracts.js';
import type { CanvasTransitionPort, CanvasTransitionRequest } from './ports.js';

let nextName = 0;
const offsets = new Map<string, readonly [number, number]>([
  ['left', [100, 0]], ['right', [-100, 0]],
  ['up', [0, 100]], ['down', [0, -100]],
]);
const easings = new Set(['linear', 'ease-in', 'ease-out', 'ease-in-out']);

export function shouldAnimate(transition: CanvasFlowTransition, wrapper: HTMLElement): boolean {
  // Respect the preference in the wrapper's window, including when embedded by a host.
  return transition.kind !== 'instant'
    && !wrapper.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export async function runTransition(port: CanvasTransitionPort, request: CanvasTransitionRequest): Promise<void> {
  let committed: Promise<void> | undefined;
  // Cache before invoking the callback so an abort during commit cannot reenter it.
  const commit = () => committed ??= Promise.resolve().then(request.commit);
  const onAbort = () => { void commit(); };
  request.signal.addEventListener('abort', onAbort, { once: true });
  try {
    // An interrupted step must still advance playback even if an adapter never calls commit.
    if (!request.signal.aborted) await port.run({ ...request, commit });
  } catch {
    // Animation is optional. A rejected adapter cannot veto the playback step.
  } finally {
    request.signal.removeEventListener('abort', onAbort);
    await commit();
  }
}

function animationRules(name: string, transition: Exclude<CanvasFlowTransition, { kind: 'instant' }>): string {
  const { kind, direction, durationMs, easing } = transition;
  const duration = Number.isInteger(durationMs) && durationMs >= 1 && durationMs <= 2000 ? durationMs : 200;
  const timing = easings.has(easing) ? easing : 'linear';
  const group = `::view-transition-group(${name}) { animation-duration: ${duration}ms; animation-timing-function: ${timing}; }`;
  const offset = direction && offsets.get(direction);
  // TODO(row 28): Match shared regions for Smart. Until then it uses native dissolve.
  if (!offset || (kind !== 'slide' && kind !== 'push')) return group;
  const [x, y] = offset;
  const outgoing = kind === 'push' ? `${name}-out` : 'none';
  return `${group}
    ::view-transition-image-pair(${name}) { overflow: clip; }
    ::view-transition-old(${name}) { animation-name: ${outgoing}; mix-blend-mode: normal; }
    ::view-transition-new(${name}) { animation-name: ${name}-in; mix-blend-mode: normal; }
    @keyframes ${name}-in { from { transform: translate(${x}%, ${y}%); } }
    @keyframes ${name}-out { to { transform: translate(${-x}%, ${-y}%); } }`;
}

async function captureDestination({ from, to, commit, signal }: CanvasTransitionRequest): Promise<void> {
  const existing = new Set(from.querySelectorAll('iframe'));
  let finish!: () => void;
  const loaded = new Promise<void>(resolve => { finish = resolve; });
  function onLoad(event: Event) {
    const frame = event.target as HTMLIFrameElement;
    // The incoming sandboxed document loads asynchronously after React mounts it.
    if (frame.tagName === 'IFRAME' && !existing.has(frame)) finish();
  }
  to.addEventListener('load', onLoad, true);
  signal.addEventListener('abort', finish, { once: true });
  const deadline = setTimeout(finish, 250);
  try {
    await commit();
    // Closing an overlay can reveal a frame that was already present.
    if (!signal.aborted && [...to.querySelectorAll('iframe')].some(frame => !existing.has(frame))) await loaded;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', finish);
    to.removeEventListener('load', onLoad, true);
  }
}

export const browserTransition: CanvasTransitionPort = {
  async run(request) {
    const { from, to, transition, signal } = request;
    const document = from.ownerDocument;
    // Keep fallback synchronous with respect to the adapter and avoid mutating unsupported documents.
    if (transition.kind === 'instant' || !document.startViewTransition || signal.aborted) {
      await request.commit();
      return;
    }
    nextName += 1;
    const name = `canvas-prototype-${nextName}`;
    const style = document.createElement('style');
    style.textContent = animationRules(name, transition);
    const original = from.style.viewTransitionName;
    const destinationName = to.style.viewTransitionName;
    from.style.viewTransitionName = name;
    document.head.append(style);
    try {
      const effect = document.startViewTransition(async () => {
        // Only one wrapper can carry the same name in either snapshot.
        from.style.viewTransitionName = original;
        to.style.viewTransitionName = name;
        await captureDestination(request);
      });
      const skip = () => effect.skipTransition();
      // Skips can reject ready while finished still resolves after the update callback.
      void effect.ready.catch(() => {});
      void effect.updateCallbackDone.catch(() => {});
      signal.addEventListener('abort', skip, { once: true });
      try {
        await effect.finished;
      } finally {
        signal.removeEventListener('abort', skip);
      }
    } finally {
      to.style.viewTransitionName = destinationName;
      from.style.viewTransitionName = original;
      style.remove();
    }
  },
};
