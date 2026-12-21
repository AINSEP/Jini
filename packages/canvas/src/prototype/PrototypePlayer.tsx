import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ScreenFrame } from '../board/ScreenFrame.js';
import type { BoardSceneElement } from '../board/ports.js';
import type { CanvasFlowState, CanvasHotspot, CanvasScreen } from '../contracts.js';
import { maxMeasureHandles } from '../ports.js';
import { advance, clipBox, measuredBoxes, playbackError, targets, visibleScreen, type HitBox } from './playback.js';
import { prepareMatches } from './matches.js';
import { nativeTransition, runTransition, shouldAnimate } from './transitions.js';
import type { PrototypePlayerProps } from './ports.js';

type ScreenProps = PrototypePlayerProps & {
  screen: CanvasScreen;
  hits?: ReturnType<typeof targets>['hits'];
  follow: (hotspot: CanvasHotspot) => void;
};

function usePreview({ board, screen, documents, measure, hits, onError }: ScreenProps, element: BoardSceneElement) {
  const [body, setBody] = useState<string>();
  const [boxes, setBoxes] = useState<ReadonlyMap<string, HitBox>>(() => new Map());
  const height = element.height / (element.width / screen.viewportWidth);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBoxes(new Map());
    setBody(undefined);

    async function prepare() {
      const resolved = documents.resolveDocument({ board, screen });
      setBody(resolved);
      const handles = [...(hits?.keys() ?? [])];
      // A screen with only a timer needs a preview but no geometry.
      if (handles.length === 0) return;
      if (handles.length > maxMeasureHandles) {
        onError(playbackError('canvas.measure.limit', `Select at most ${maxMeasureHandles} handles on this screen.`));
        return;
      }
      const rows = await measure({ screen, body: resolved, viewport: { width: screen.viewportWidth, height }, handles, signal });
      // An adapter may finish after its screen, revision, or document binding is replaced.
      if (signal.aborted) return;
      const measured = measuredBoxes(handles, rows);
      // Reject the entire batch when its handle mapping is ambiguous.
      if (measured) setBoxes(measured);
      else onError(playbackError('canvas.port.invalid', 'Prototype measurement returned invalid handle boxes.'));
    }

    void prepare().catch(() => {
      if (!signal.aborted) onError(playbackError('canvas.port.failed', 'Prototype preview could not resolve or measure this screen.'));
    });
    return () => controller.abort();
  }, [board, screen, documents, measure, hits, onError, height]);
  return { body, boxes };
}

function hitSize(box: HitBox): number {
  return box.width * box.height;
}

function Preview({ usePreviewHook = usePreview, ...props }: ScreenProps & { usePreviewHook?: typeof usePreview }) {
  const { screen, hits, follow } = props;
  const scale = screen.scale ?? 1;
  const element = {
    id: screen.id, kind: 'screen', x: 0, y: 0, width: screen.width * scale, height: screen.height * scale,
  } as const;
  const { body, boxes } = usePreviewHook(props, element);
  const ratio = element.width / screen.viewportWidth;
  // Paint smaller nested targets above their containing targets.
  const ordered = [...boxes].sort(([, a], [, b]) => hitSize(b) - hitSize(a));
  return <div style={{ position: 'relative', width: element.width, height: element.height, overflow: 'hidden' }}>
    {body !== undefined && <ScreenFrame screen={screen} element={element} body={body} />}
    {ordered.map(([handle, measured]) => {
      const box = clipBox(measured, screen.viewportWidth, element.height / ratio);
      const hit = hits?.get(handle);
      const hover = hit?.hover;
      const activate = hit?.click ?? hover;
      // Hidden and entirely offscreen boxes cannot receive focus or activate a prototype step.
      if (!activate || !hitSize(box)) return null;
      return <button key={handle} type="button" aria-label={handle}
        onClick={() => follow(activate)} onMouseEnter={hover && (() => follow(hover))}
        style={{
          position: 'absolute', left: box.x * ratio, top: box.y * ratio,
          width: box.width * ratio, height: box.height * ratio,
          background: 'transparent', border: 0, cursor: 'pointer',
        }} />;
    })}
  </div>;
}

function wrapTab(event: KeyboardEvent<HTMLDialogElement>): void {
  if (event.key !== 'Tab') return;
  const buttons = event.currentTarget.querySelectorAll('button');
  const first = buttons[0];
  const last = buttons[buttons.length - 1];
  const edge = event.shiftKey ? first : last;
  // Keep traversal inside the overlay even when the browser would focus its own chrome.
  if (event.currentTarget.ownerDocument.activeElement !== edge) return;
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
}

function Overlay({ close, ...props }: ScreenProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} aria-label={props.screen.title ?? 'Prototype overlay'} onKeyDown={wrapTab}
    onCancel={event => { event.preventDefault(); close(); }}>
    <button type="button" onClick={close}>Back</button>
    <Preview {...props} />
  </dialog>;
}

function matchNavigation(
  transition: NonNullable<CanvasHotspot['transition']>, element: HTMLElement,
  state: CanvasFlowState, next: CanvasFlowState, props: PrototypePlayerProps, signal: AbortSignal,
) {
  // Overlay surfaces are modal and cannot share a single clipped preview with their base screen.
  if (transition.kind !== 'smart' || state.overlayId || next.overlayId || state.screenId === next.screenId) return undefined;
  const document = element.ownerDocument;
  // Skip geometry work when native support is absent and the host has no adapter.
  if (!props.transition && !document.startViewTransition) return undefined;
  const from = props.board.screens.find(screen => screen.id === state.screenId);
  const to = props.board.screens.find(screen => screen.id === next.screenId);
  return from && to ? prepareMatches(props, document, from, to, signal) : undefined;
}

function usePlaybackTransition(
  state: CanvasFlowState,
  setState: (next: CanvasFlowState) => void,
  props: PrototypePlayerProps,
) {
  const wrapper = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController>(null);
  const rendered = useRef<() => void>(null);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    rendered.current?.();
    rendered.current = null;
  }, [state]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      // A replacement revision owns a fresh session. Release callbacks waiting on this DOM.
      mounted.current = false;
      active.current?.abort();
      rendered.current?.();
    };
  }, []);

  function show(next: CanvasFlowState, transition: NonNullable<CanvasHotspot['transition']>) {
    const element = wrapper.current;
    // A newer step interrupts the previous animation without sharing its snapshot name.
    if (active.current) {
      const previous = active.current;
      active.current = null;
      previous.abort();
      setState(next);
      return;
    }
    // React must be able to commit the destination even without visual effects.
    if (!element || !shouldAnimate(transition, element)) {
      setState(next);
      return;
    }

    const controller = new AbortController();
    active.current = controller;
    void play(element, next, transition, controller).finally(() => {
      // A superseded animation must not clear its replacement's controller.
      if (active.current === controller) active.current = null;
    });
  }

  async function play(
    element: HTMLElement, next: CanvasFlowState, transition: NonNullable<CanvasHotspot['transition']>,
    controller: AbortController,
  ) {
    const { signal } = controller;
    const shared = matchNavigation(transition, element, state, next, props, signal);
    // Keep the existing synchronous adapter invocation for ordinary transitions.
    const regions = shared && await shared;
    if (signal.aborted) return;
    await runTransition(props.transition ?? nativeTransition(regions), {
      from: element, to: element, transition, matches: regions?.matches ?? [], signal,
      commit: () => new Promise<void>(resolve => {
        // An obsolete session has no destination DOM for a late adapter callback to update.
        // A superseded step must also leave the newer playback state alone.
        if (!mounted.current || active.current !== controller) {
          resolve();
          return;
        }
        rendered.current = resolve;
        setState(next);
      }),
    });
  }

  return { wrapper, show };
}

function Session({ start, usePlaybackTransitionHook = usePlaybackTransition, ...props }: PrototypePlayerProps & {
  start: string;
  usePlaybackTransitionHook?: typeof usePlaybackTransition;
}) {
  const { board, onError } = props;
  const [state, setState] = useState<CanvasFlowState>({ screenId: start, history: [] });
  const current = useRef(state);
  const { wrapper, show } = usePlaybackTransitionHook(state, setState, props);
  const visited = useRef(new Set([start]));
  const source = visibleScreen(state);
  const base = useMemo(() => targets(board, state.screenId), [board, state.screenId]);
  const active = useMemo(() => source === state.screenId ? base : targets(board, source), [board, base, source, state.screenId]);
  const { timer } = active;

  function follow(link?: CanvasHotspot) {
    // Events from a disappearing surface must not act on its replacement.
    if (current.current !== state) return;
    let next: CanvasFlowState;
    try {
      next = advance(board, state, visited.current, link);
    } catch (error) {
      onError(error as ReturnType<typeof playbackError>);
      return;
    }
    // A missing target or empty history produces no state or snapshot change.
    if (next === state) return;
    current.current = next;
    show(next, link?.transition ?? { kind: 'instant' });
  }

  useLayoutEffect(() => {
    const delay = timer?.delayMs;
    // Legacy or malformed timer metadata must never run a tight loop.
    if (delay === undefined || !Number.isInteger(delay) || delay < 100 || delay > 60000) return;
    const timeout = setTimeout(() => follow(timer), delay);
    return () => clearTimeout(timeout);
  }, [state, timer, board, onError]);

  const screen = board.screens.find(row => row.id === state.screenId)!;
  const overlay = board.screens.find(row => row.id === state.overlayId);
  return <div ref={wrapper} style={{ width: 'fit-content' }}>
    {state.history.length > 0 && <button type="button" onClick={() => follow()}>Back</button>}
    <Preview key={screen.id} {...props} screen={screen} follow={follow} hits={base.hits} />
    {overlay && <Overlay key={overlay.id} {...props} screen={overlay} hits={active.hits} follow={follow} close={() => follow()} />}
  </div>;
}

function MissingStart({ onError }: Pick<PrototypePlayerProps, 'onError'>) {
  useLayoutEffect(() => {
    onError(playbackError('canvas.flow.start', 'Choose a valid start screen.'));
  }, [onError]);
  return null;
}

export function PrototypePlayer(props: PrototypePlayerProps) {
  const { board, onError } = props;
  const report = useRef(onError);
  useLayoutEffect(() => { report.current = onError; }, [onError]);
  // A replacement error callback should not restart active timers or measurements.
  const notify = useCallback<PrototypePlayerProps['onError']>(error => report.current(error), []);
  const start = board.screens.find(screen => screen.id === board.startScreenId);
  // Playback and pending effects belong to one board revision.
  if (!start) return <MissingStart onError={notify} />;
  return <Session key={JSON.stringify([board.id, board.revision, start.id])} {...props} onError={notify} start={start.id} />;
}
