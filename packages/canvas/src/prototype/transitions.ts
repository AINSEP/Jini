import type { SharedRegions } from './matches.js';
import type { HitBox } from './playback.js';
import type { CanvasFlowTransition } from '../contracts.js';
import type { CanvasTransitionPort, CanvasTransitionRequest } from './ports.js';

const offsets: ReadonlyMap<string, readonly [number, number]> = new Map<string, readonly [number, number]>([
  ['left', [100, 0]], ['right', [-100, 0]],
  ['up', [0, 100]], ['down', [0, -100]],
]);
const easings: ReadonlySet<string> = new Set(['linear', 'ease-in', 'ease-out', 'ease-in-out']);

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

const frameSelector = 'iframe[sandbox=""][srcdoc][inert]';

function baseClip(boxes: readonly HitBox[], width: string, height: string): string {
  const holes = boxes.map(({ x, y, width, height }) =>
    `${x}px ${y}px, ${x + width}px ${y}px, ${x + width}px ${y + height}px, ${x}px ${y + height}px, ${x}px ${y}px, 0 0`);
  // The even-odd polygon cuts one hole per region. The path to and from each hole cancels itself.
  return `polygon(evenodd, 0 0, ${width} 0, ${width} ${height}, 0 ${height}, 0 0, ${holes.join(', ')})`;
}

function regionCopy(frame: HTMLIFrameElement, box: HitBox) {
  const document = frame.ownerDocument;
  const region = document.createElement('div');
  region.inert = true;
  Object.assign(region.style, {
    position: 'absolute', overflow: 'hidden', pointerEvents: 'none', visibility: 'hidden',
    left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`,
  });
  const copy = document.createElement('iframe');
  copy.setAttribute('sandbox', '');
  copy.inert = true;
  copy.tabIndex = -1;
  Object.assign(copy.style, {
    position: 'absolute', border: '0', pointerEvents: 'none',
    left: `${-box.x}px`, top: `${-box.y}px`, width: frame.style.width, height: frame.style.height,
  });
  const loaded = new Promise<void>(resolve => copy.addEventListener('load', () => resolve(), { once: true }));
  copy.srcdoc = frame.srcdoc;
  region.append(copy);
  frame.after(region);
  return { region, loaded };
}

function clipForPreview(frame: HTMLIFrameElement, body: string, boxes: readonly HitBox[]): string | undefined {
  // Require the exact measured preview and an unmodified clip so a hole cannot remove unrelated paint.
  if (frame.srcdoc !== body || frame.style.clipPath) return undefined;
  const clip = baseClip(boxes, frame.style.width, frame.style.height);
  return frame.ownerDocument.defaultView?.CSS.supports('clip-path', clip) ? clip : undefined;
}

async function isolateRegions(
  wrapper: HTMLElement, body: string, boxes: readonly HitBox[], names: readonly string[], signal: AbortSignal,
) {
  const frame = wrapper.querySelector<HTMLIFrameElement>(frameSelector);
  // A wrapper without the inert preview cannot supply a shared snapshot.
  if (!frame || signal.aborted) return undefined;
  const clip = clipForPreview(frame, body, boxes);
  if (!clip) return undefined;
  const copies = boxes.map(box => regionCopy(frame, box));
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(250)]);
  let stop!: () => void;
  const cancelled = new Promise<false>(resolve => { stop = () => resolve(false); });
  bounded.addEventListener('abort', stop, { once: true });
  const removeCopies = () => copies.forEach(({ region }) => region.remove());
  try {
    const ready = await Promise.race([Promise.all(copies.map(copy => copy.loaded)), cancelled]);
    // A new screen or failed clone must leave the original preview intact.
    if (!ready || signal.aborted || !frame.isConnected || frame.srcdoc !== body) {
      removeCopies();
      return undefined;
    }
    frame.style.clipPath = clip;
    copies.forEach(({ region }, index) => {
      region.style.viewTransitionName = names[index]!;
      region.style.visibility = 'visible';
    });
    return () => {
      frame.style.removeProperty('clip-path');
      removeCopies();
    };
  } finally {
    bounded.removeEventListener('abort', stop);
  }
}

async function animate(
  request: CanvasTransitionRequest, transition: Exclude<CanvasFlowTransition, { kind: 'instant' }>,
  shared?: SharedRegions,
): Promise<void> {
  const { from, to, signal } = request;
  const document = from.ownerDocument;
  // A random suffix keeps two players in one document from sharing a view-transition name.
  const name = `canvas-prototype-${Math.random().toString(36).slice(2, 10)}`;
  const names = shared?.matches.map((_, index) => `${name}-region-${index}`) ?? [];
  let sourceCleanup: (() => void) | undefined;
  let destinationCleanup: (() => void) | undefined;
  const style = document.createElement('style');
  const original = from.style.viewTransitionName;
  const destinationName = to.style.viewTransitionName;
  try {
    if (shared) {
      sourceCleanup = await isolateRegions(from, shared.sourceDocument, shared.matches.map(match => match.from), names, signal);
    }
    // Region preparation can outlive the current playback session.
    if (signal.aborted) return;
    const activeNames = sourceCleanup ? [name, ...names] : [name];
    style.textContent = activeNames.map(id => animationRules(id, transition)).join('\n');
    from.style.viewTransitionName = name;
    document.head.append(style);
    const effect = document.startViewTransition(async () => {
      // The old snapshot owns its own copies. Remove them before rendering the destination.
      sourceCleanup?.();
      sourceCleanup = undefined;
      // Only one wrapper can carry the same name in either snapshot.
      from.style.viewTransitionName = original;
      to.style.viewTransitionName = name;
      await captureDestination(request);
      if (shared && activeNames.length > 1) {
        destinationCleanup = await isolateRegions(to, shared.destinationDocument, shared.matches.map(match => match.to), names, signal);
        // A missing destination after the old capture would animate an unmatched cutout.
        if (!destinationCleanup) effect.skipTransition();
      }
    });
    await waitForEffect(effect, signal);
  } finally {
    destinationCleanup?.();
    sourceCleanup?.();
    to.style.viewTransitionName = destinationName;
    from.style.viewTransitionName = original;
    style.remove();
  }
}

async function waitForEffect(effect: ViewTransition, signal: AbortSignal): Promise<void> {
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
}

export function nativeTransition(shared?: SharedRegions): CanvasTransitionPort {
  return {
    async run(request) {
      const { from, transition, signal } = request;
      // Keep fallback synchronous with respect to the adapter and avoid mutating unsupported documents.
      if (transition.kind === 'instant' || !from.ownerDocument.startViewTransition || signal.aborted) {
        await request.commit();
        return;
      }
      await animate(request, transition, shared);
    },
  };
}
