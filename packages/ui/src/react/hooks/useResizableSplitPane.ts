// Pointer-drag-resizable split pane: one pane has a persisted, clamped size.
// The split container exposes a `style` with the CSS custom properties/grid
// tracks needed to render both panes plus a handle. RAF-throttled pointer
// tracking, RTL-aware, keyboard-resizable (arrow keys/Home/End on the handle),
// ResizeObserver-clamped so the primary pane's maximum shrinks with the
// container instead of overflowing it, localStorage-persisted (skipped
// entirely outside the browser or when storage is unavailable). Not tied to
// any one feature domain — feature-local hooks live inside their own
// `features/<domain>/react/hooks/` instead.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';

export interface UseResizableSplitPaneOptions {
  /** Direction of movement. In vertical mode render the secondary pane, separator, then bottom pane. */
  orientation?: 'horizontal' | 'vertical';
  /** Accessible name and tooltip when spreading handleProps. */
  handleLabel?: string;
  /** Bottom pane dimensions in pixels. Omitted values fall back to their width counterparts. */
  defaultHeight?: number;
  minHeight?: number;
  maxHeight?: number;
  handleHeight?: number;
  minSecondaryHeight?: number;
  /** localStorage key the last-committed size persists under. Omit to use a generic, package-neutral default key. */
  storageKey?: string;
  /** Width (px) used before any persisted value is read, and not as the Home-key target. Default 460. Home goes to `minWidth`. */
  defaultWidth?: number;
  /** Hard floor (px) the primary pane's width is clamped to. Default 345. */
  minWidth?: number;
  /** Hard ceiling (px) the primary pane's width is clamped to, before container-width narrowing. Default 720. */
  maxWidth?: number;
  /** Width (px) reserved for the drag handle itself in the computed grid-template-columns. Default 8. */
  handleWidth?: number;
  /** Minimum width (px) the secondary pane keeps; the primary pane's effective max shrinks to preserve it. Default 400. */
  minSecondaryWidth?: number;
  /** Pixels moved per ArrowLeft/ArrowRight keypress on the handle. Default 16. A vertical split uses ArrowUp/ArrowDown. */
  keyboardStep?: number;
}

export interface ResizableSplitPaneController {
  /** Height aliases for the committed size and limits in vertical mode. */
  height?: number;
  maxHeight?: number;
  secondaryMinHeight?: number;
  /** Spread onto a focusable separator to bind both input methods and the current accessible range. */
  handleProps: {
    role: 'separator';
    tabIndex: 0;
    title: string;
    'aria-label': string;
    'aria-orientation': 'horizontal' | 'vertical';
    'aria-valuenow': number;
    'aria-valuemin': number;
    'aria-valuemax': number;
    style: CSSProperties;
    onPointerDown: ResizableSplitPaneController['onHandlePointerDown'];
    onKeyDown: ResizableSplitPaneController['onHandleKeyDown'];
    onBlur: ResizableSplitPaneController['onHandleBlur'];
  };
  /** The primary pane's current committed width (px), or bottom height in vertical mode. */
  width: number;
  /** The primary pane's current effective max width (px), narrowed by container size. */
  maxWidth: number;
  /** The secondary pane's current effective min width (px); 0 once the container is too narrow to guarantee it. */
  secondaryMinWidth: number;
  /** True while a pointer drag is in progress. */
  isResizing: boolean;
  /** Attach to the split container element (the one whose grid-template-columns this hook manages). A vertical split manages its rows. */
  containerRef: RefObject<HTMLDivElement | null>;
  /** Attach to the drag handle element's onPointerDown. */
  onHandlePointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Attach to the drag handle element's onKeyDown (arrows on the active axis, Home and End). */
  onHandleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  /** Attach to the drag handle element's onBlur — cancels an in-progress drag if focus leaves mid-resize. */
  onHandleBlur: () => void;
  /** Spread onto the split container: sets the CSS custom properties and grid-template-columns (or rows) for the current width or height. */
  containerStyle: CSSProperties & {
    '--resizable-split-pane-primary-width': string;
    '--resizable-split-pane-primary-height'?: string;
    '--resizable-split-pane-secondary-track': string;
  };
}

const DEFAULT_STORAGE_KEY = 'jini.resizable-split-pane.width';

function clampPreferredWidth(width: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(width)));
}

function clampWidthForMax(width: number, min: number, max: number, effectiveMax: number): number {
  const clampedMax = Math.max(0, Math.min(max, Math.floor(effectiveMax)));
  const clampedMin = Math.min(min, clampedMax);
  return Math.min(clampedMax, Math.max(clampedMin, Math.round(width)));
}

// Exported (despite being module-private in spirit) so their `typeof window
// === 'undefined'` SSR guards can be exercised for real under a
// `@vitest-environment node` companion test — this package's default jsdom
// environment always defines `window`, so that branch is otherwise
// unreachable. See `packages/ui/src/react/hooks/__tests__/useResizableSplitPane.test.tsx`.
export function readSavedWidth({ storageKey, defaultWidth, min, max }: { storageKey: string; defaultWidth: number; min: number; max: number }, _optional = {}): number {
  if (typeof window === 'undefined') return defaultWidth;
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(parsed) ? clampPreferredWidth(parsed, min, max) : defaultWidth;
  } catch {
    return defaultWidth;
  }
}

export function saveWidth({ storageKey, width, min, max }: { storageKey: string; width: number; min: number; max: number }, _optional = {}): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey, String(clampPreferredWidth(width, min, max)));
  } catch {
    // localStorage can be unavailable in hardened browser contexts.
  }
}

/** The same tracks drive the initial render and live drag. The bottom pane follows the handle. */
function gridTracks(vertical: boolean, size: number, handle: number, secondary: string) {
  return vertical
    ? { gridTemplateRows: `${secondary} ${handle}px ${size}px` }
    : { gridTemplateColumns: `${size}px ${handle}px ${secondary}` };
}

function applyContainerSize(
  container: HTMLDivElement | null,
  size: number,
  secondaryTrack: string,
  handleSize: number,
  vertical: boolean,
): void {
  if (!container) return;
  container.style.setProperty(vertical ? '--resizable-split-pane-primary-height' : '--resizable-split-pane-primary-width', `${size}px`);
  Object.assign(container.style, gridTracks(vertical, size, handleSize, secondaryTrack));
}

// Normalize height options once so both axes share the existing width limits, persistence and cancellation.
interface SplitPaneConfig {
  vertical: boolean;
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidthOption: number;
  handleWidth: number;
  minSecondaryWidth: number;
  keyboardStep: number;
  minNormalContainerWidth: number;
}

function bottomPaneOptions(options: UseResizableSplitPaneOptions) {
  return {
    storageKey: options.storageKey ?? 'jini.resizable-split-pane.height',
    defaultWidth: options.defaultHeight ?? options.defaultWidth,
    minWidth: options.minHeight ?? options.minWidth,
    maxWidth: options.maxHeight ?? options.maxWidth,
    handleWidth: options.handleHeight ?? options.handleWidth,
    minSecondaryWidth: options.minSecondaryHeight ?? options.minSecondaryWidth,
    keyboardStep: options.keyboardStep,
  };
}

function resolveSplitPaneConfig(input: UseResizableSplitPaneOptions): SplitPaneConfig {
  const vertical = input.orientation === 'vertical';
  const options = vertical ? bottomPaneOptions(input) : input;
  const minWidth = options.minWidth ?? 345;
  const handleWidth = options.handleWidth ?? 8;
  const minSecondaryWidth = options.minSecondaryWidth ?? 400;
  return {
    vertical,
    storageKey: options.storageKey ?? DEFAULT_STORAGE_KEY,
    defaultWidth: options.defaultWidth ?? 460,
    minWidth,
    maxWidthOption: options.maxWidth ?? 720,
    handleWidth,
    minSecondaryWidth,
    keyboardStep: options.keyboardStep ?? 16,
    minNormalContainerWidth: minWidth + handleWidth + minSecondaryWidth,
  };
}

type ApplyWidthOptions = { commitState?: boolean };

interface ContainerMeasurementDeps {
  config: SplitPaneConfig;
  containerRef: RefObject<HTMLDivElement | null>;
  preferredWidthRef: MutableRefObject<number>;
  maxWidthRef: MutableRefObject<number>;
  renderPreferredWidth: (preferredWidth: number, effectiveMax?: number) => number;
  setSecondaryMinWidth: (width: number) => void;
  setMaxWidth: (width: number) => void;
}

/** Re-derives the primary pane's max width (and the secondary's min) whenever the container resizes. */
function useContainerMeasurement({
  config,
  containerRef,
  preferredWidthRef,
  maxWidthRef,
  renderPreferredWidth,
  setSecondaryMinWidth,
  setMaxWidth,
}: ContainerMeasurementDeps) {
  const { vertical, maxWidthOption, handleWidth, minSecondaryWidth, minNormalContainerWidth } = config;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const updateAllowedWidth = () => {
      const containerWidth = vertical ? container.clientHeight : container.clientWidth;
      const unmeasured = !Number.isFinite(containerWidth) || containerWidth <= 0;
      const nextSecondaryMin = !unmeasured && containerWidth < minNormalContainerWidth ? 0 : minSecondaryWidth;
      const nextMax =
        unmeasured
          ? maxWidthOption
          : Math.max(0, Math.min(maxWidthOption, Math.floor(containerWidth - handleWidth - nextSecondaryMin)));
      maxWidthRef.current = nextMax;
      setSecondaryMinWidth(nextSecondaryMin);
      setMaxWidth(nextMax);
      renderPreferredWidth(preferredWidthRef.current, nextMax);
    };

    updateAllowedWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateAllowedWidth);
      observer.observe(container);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateAllowedWidth);
    return () => window.removeEventListener('resize', updateAllowedWidth);
  }, [vertical, renderPreferredWidth, minNormalContainerWidth, minSecondaryWidth, maxWidthOption, handleWidth, containerRef, preferredWidthRef, maxWidthRef, setSecondaryMinWidth, setMaxWidth]);
}

/** A host can redock the same instance. Restore the new axis before measuring its grid. */
function useRestoreAxisSize(config: SplitPaneConfig, preferred: MutableRefObject<number>) {
  const { vertical, storageKey, defaultWidth, minWidth, maxWidthOption } = config;
  const previousAxis = useRef(vertical);
  useLayoutEffect(() => {
    if (previousAxis.current === vertical) return;
    previousAxis.current = vertical;
    preferred.current = readSavedWidth({ storageKey, defaultWidth, min: minWidth, max: maxWidthOption });
  }, [vertical, storageKey, defaultWidth, minWidth, maxWidthOption, preferred]);
}

/** The committed/preferred width, its container-narrowed max, and the CSS it renders into the container. */
function useSplitPaneWidth(config: SplitPaneConfig, containerRef: RefObject<HTMLDivElement | null>) {
  const { vertical, storageKey, defaultWidth, minWidth, maxWidthOption, handleWidth, minSecondaryWidth } = config;
  const [width, setWidth] = useState(() => readSavedWidth({ storageKey, defaultWidth, min: minWidth, max: maxWidthOption }));
  const [maxWidth, setMaxWidth] = useState(maxWidthOption);
  const [secondaryMinWidth, setSecondaryMinWidth] = useState(minSecondaryWidth);
  const widthRef = useRef(width);
  const preferredWidthRef = useRef(width);
  const maxWidthRef = useRef(maxWidth);

  useRestoreAxisSize(config, preferredWidthRef);

  const secondaryTrack = secondaryMinWidth === 0 ? 'minmax(0, 1fr)' : `minmax(${secondaryMinWidth}px, 1fr)`;

  const renderPreferredWidth = useCallback(
    (preferredWidth: number, effectiveMax = maxWidthRef.current, opts: ApplyWidthOptions = {}): number => {
      const next = clampWidthForMax(preferredWidth, minWidth, maxWidthOption, effectiveMax);
      widthRef.current = next;
      applyContainerSize(containerRef.current, next, secondaryTrack, handleWidth, vertical);
      if (opts.commitState !== false) setWidth(next);
      return next;
    },
    [minWidth, maxWidthOption, secondaryTrack, handleWidth, vertical, containerRef],
  );

  const applyWidth = useCallback(
    (nextWidth: number, opts: ApplyWidthOptions = {}): number => {
      const nextPreferred = clampPreferredWidth(
        clampWidthForMax(nextWidth, minWidth, maxWidthOption, maxWidthRef.current),
        minWidth,
        maxWidthOption,
      );
      preferredWidthRef.current = nextPreferred;
      return renderPreferredWidth(nextPreferred, maxWidthRef.current, opts);
    },
    [renderPreferredWidth, minWidth, maxWidthOption],
  );

  useEffect(() => {
    widthRef.current = width;
    applyContainerSize(containerRef.current, width, secondaryTrack, handleWidth, vertical);
  }, [width, secondaryTrack, handleWidth, vertical, containerRef]);

  useEffect(() => {
    maxWidthRef.current = maxWidth;
  }, [maxWidth]);

  useContainerMeasurement({
    config, containerRef, preferredWidthRef, maxWidthRef, renderPreferredWidth, setSecondaryMinWidth, setMaxWidth,
  });

  return {
    width, maxWidth, secondaryMinWidth, secondaryTrack,
    widthRef, preferredWidthRef, maxWidthRef, renderPreferredWidth, applyWidth,
  };
}

interface DragRefs {
  widthRef: MutableRefObject<number>;
  preferredWidthRef: MutableRefObject<number>;
  resizeStartPreferredWidthRef: MutableRefObject<number>;
  resizeStateRef: MutableRefObject<{
    startPosition: number;
    startWidth: number;
    reversed: boolean;
    hasMoved: boolean;
  } | null>;
  pointerCleanupRef: MutableRefObject<(() => void) | null>;
  pointerFrameRef: MutableRefObject<number | null>;
  pendingPositionRef: MutableRefObject<number | null>;
}

function useDragRefs(widthRef: DragRefs['widthRef'], preferredWidthRef: DragRefs['preferredWidthRef']): DragRefs {
  const resizeStartPreferredWidthRef = useRef(preferredWidthRef.current);
  const resizeStateRef = useRef<DragRefs['resizeStateRef']['current']>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const pointerFrameRef = useRef<number | null>(null);
  const pendingPositionRef = useRef<number | null>(null);
  return useMemo(
    () => ({
      widthRef,
      preferredWidthRef,
      resizeStartPreferredWidthRef,
      resizeStateRef,
      pointerCleanupRef,
      pointerFrameRef,
      pendingPositionRef,
    }),
    [widthRef, preferredWidthRef],
  );
}

/** Applies the last queued pointer coordinate (RAF-throttled by the caller) to the pane width. */
function createPendingMoveFlusher({ refs, applyWidth }: {
  refs: DragRefs;
  applyWidth: (width: number, opts: ApplyWidthOptions) => number;
}) {
  const updateFromPosition = (position: number) => {
    // Non-null assertion, not a guard: finishResize (the only place
    // resizeStateRef is cleared) always tears down the pointermove
    // listener that reaches this function in the same synchronous call
    // that clears the ref, and also cancels any pending RAF before
    // returning — so no queued pointermove/RAF callback can ever
    // observe a null state here.
    const state = refs.resizeStateRef.current!;
    const delta = position - state.startPosition;
    if (delta === 0 && !state.hasMoved) return;
    state.hasMoved = true;
    const rawWidth = state.startWidth + (state.reversed ? -delta : delta);
    applyWidth(rawWidth, { commitState: false });
  };

  return () => {
    if (refs.pointerFrameRef.current !== null) {
      cancelAnimationFrame(refs.pointerFrameRef.current);
      refs.pointerFrameRef.current = null;
    }
    const position = refs.pendingPositionRef.current;
    refs.pendingPositionRef.current = null;
    if (position !== null) updateFromPosition(position);
  };
}

// Up always grows a bottom pane, including in RTL. Only column movement follows text direction.
function reversedAxis(vertical: boolean, container: HTMLElement | null) {
  return vertical || (container !== null && window.getComputedStyle(container).direction === 'rtl');
}

interface PointerDragDeps {
  vertical: boolean;
  event: ReactPointerEvent<HTMLElement>;
  container: HTMLDivElement;
  refs: DragRefs;
  applyWidth: (width: number, opts: ApplyWidthOptions) => number;
  restoreStartWidth: () => void;
  finishResize: (saveFinalWidth?: boolean) => void;
}

/** Starts a window-level pointer drag session (move/up/cancel/blur), recording the start state. */
function beginPointerDrag({ vertical, event, container, refs, applyWidth, restoreStartWidth, finishResize }: PointerDragDeps) {
  const flushPendingPointerMove = createPendingMoveFlusher({ refs, applyWidth });

  refs.resizeStateRef.current = {
    startPosition: vertical ? event.clientY : event.clientX,
    startWidth: refs.widthRef.current,
    reversed: reversedAxis(vertical, container),
    hasMoved: false,
  };

  const handlePointerMove = (moveEvent: PointerEvent) => {
    refs.pendingPositionRef.current = vertical ? moveEvent.clientY : moveEvent.clientX;
    if (refs.pointerFrameRef.current !== null) return;
    refs.pointerFrameRef.current = requestAnimationFrame(() => {
      refs.pointerFrameRef.current = null;
      flushPendingPointerMove();
    });
  };
  const handlePointerEnd = () => {
    flushPendingPointerMove();
    finishResize(true);
  };
  const handlePointerCancel = () => {
    flushPendingPointerMove();
    restoreStartWidth();
    finishResize(false);
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', handlePointerEnd);
    window.removeEventListener('pointercancel', handlePointerCancel);
    window.removeEventListener('blur', handlePointerCancel);
  };

  refs.pointerCleanupRef.current = cleanup;
  window.addEventListener('pointermove', handlePointerMove);
  window.addEventListener('pointerup', handlePointerEnd);
  window.addEventListener('pointercancel', handlePointerCancel);
  window.addEventListener('blur', handlePointerCancel);
}

/** Detaches the drag listeners and clears all in-flight drag state. */
function teardownDrag(refs: DragRefs) {
  refs.pointerCleanupRef.current?.();
  refs.pointerCleanupRef.current = null;
  if (refs.pointerFrameRef.current !== null) {
    cancelAnimationFrame(refs.pointerFrameRef.current);
    refs.pointerFrameRef.current = null;
  }
  refs.pendingPositionRef.current = null;
  refs.resizeStateRef.current = null;
}

type SplitPaneWidth = ReturnType<typeof useSplitPaneWidth>;

/** Pointer-drag resizing: the `isResizing` flag, drag session lifecycle, and the handle's pointer/blur handlers. */
function usePointerResize({ config, containerRef, paneWidth }: {
  config: SplitPaneConfig;
  containerRef: RefObject<HTMLDivElement | null>;
  paneWidth: SplitPaneWidth;
}) {
  const { vertical, storageKey, minWidth, maxWidthOption } = config;
  const { widthRef, preferredWidthRef, applyWidth, renderPreferredWidth } = paneWidth;
  const [isResizing, setIsResizing] = useState(false);
  const refs = useDragRefs(widthRef, preferredWidthRef);
  const { resizeStartPreferredWidthRef, pointerCleanupRef } = refs;

  const finishResize = useCallback(
    (saveFinalWidth = true) => {
      teardownDrag(refs);
      setIsResizing(false);
      if (saveFinalWidth) {
        const finalWidth = renderPreferredWidth(preferredWidthRef.current);
        saveWidth({ storageKey, width: finalWidth, min: minWidth, max: maxWidthOption });
      }
    },
    [renderPreferredWidth, storageKey, minWidth, maxWidthOption, refs, preferredWidthRef],
  );

  useEffect(() => () => finishResize(false), [finishResize]);

  const restoreStartWidth = useCallback(() => {
    preferredWidthRef.current = resizeStartPreferredWidthRef.current;
    renderPreferredWidth(resizeStartPreferredWidthRef.current);
  }, [preferredWidthRef, resizeStartPreferredWidthRef, renderPreferredWidth]);

  const onHandlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const container = containerRef.current;
      if (!container) return;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      pointerCleanupRef.current?.();
      setIsResizing(true);
      resizeStartPreferredWidthRef.current = preferredWidthRef.current;
      beginPointerDrag({ vertical, event, container, refs, applyWidth, restoreStartWidth, finishResize });
    },
    [vertical, applyWidth, finishResize, restoreStartWidth, containerRef, refs, pointerCleanupRef, resizeStartPreferredWidthRef, preferredWidthRef],
  );

  const onHandleBlur = useCallback(() => {
    if (!pointerCleanupRef.current) return;
    restoreStartWidth();
    finishResize(false);
  }, [finishResize, restoreStartWidth, pointerCleanupRef]);

  return { isResizing, onHandlePointerDown, onHandleBlur };
}


/** ArrowLeft/ArrowRight/Home/End on the handle (RTL-aware), persisting each committed width. A vertical
 * split uses ArrowUp/ArrowDown and commits a height. */
function useKeyboardResize({ config, containerRef, paneWidth }: {
  config: SplitPaneConfig;
  containerRef: RefObject<HTMLDivElement | null>;
  paneWidth: SplitPaneWidth;
}) {
  const { vertical, storageKey, minWidth, maxWidthOption, keyboardStep } = config;
  const { widthRef, maxWidthRef, applyWidth } = paneWidth;

  return useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const container = containerRef.current;
      // ArrowRight grows the pane in LTR and shrinks it in RTL; ArrowLeft is the mirror.
      const step = (reversedAxis(vertical, container) ? -1 : 1) * keyboardStep;
      const nextWidth = new Map<string, number>([
        [vertical ? 'ArrowUp' : 'ArrowLeft', widthRef.current - step],
        [vertical ? 'ArrowDown' : 'ArrowRight', widthRef.current + step],
        ['Home', minWidth],
        ['End', maxWidthRef.current],
      ]).get(event.key);
      if (nextWidth === undefined) return;
      event.preventDefault();
      const next = applyWidth(nextWidth);
      saveWidth({ storageKey, width: next, min: minWidth, max: maxWidthOption });
    },
    [vertical, applyWidth, keyboardStep, minWidth, maxWidthOption, storageKey, containerRef, widthRef, maxWidthRef],
  );
}

export function useResizableSplitPane(
  options: UseResizableSplitPaneOptions = {},
): ResizableSplitPaneController {
  const config = resolveSplitPaneConfig(options);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const paneWidth = useSplitPaneWidth(config, containerRef);
  const { isResizing, onHandlePointerDown, onHandleBlur } = usePointerResize({ config, containerRef, paneWidth });
  const onHandleKeyDown = useKeyboardResize({ config, containerRef, paneWidth });
  const { width, maxWidth, secondaryMinWidth, secondaryTrack } = paneWidth;
  const { vertical } = config;
  const label = options.handleLabel ?? 'Resize pane';

  return {
    width,
    maxWidth,
    secondaryMinWidth,
    ...(vertical && { height: width, maxHeight: maxWidth, secondaryMinHeight: secondaryMinWidth }),
    isResizing,
    containerRef,
    onHandlePointerDown,
    onHandleKeyDown,
    onHandleBlur,
    handleProps: {
      role: 'separator',
      tabIndex: 0,
      title: label,
      'aria-label': label,
      // ARIA describes the separator itself, perpendicular to the drag direction.
      'aria-orientation': vertical ? 'horizontal' : 'vertical',
      'aria-valuenow': width,
      'aria-valuemin': Math.min(config.minWidth, maxWidth),
      'aria-valuemax': maxWidth,
      style: { touchAction: 'none', cursor: vertical ? 'row-resize' : 'col-resize' },
      onPointerDown: onHandlePointerDown,
      onKeyDown: onHandleKeyDown,
      onBlur: onHandleBlur,
    },
    containerStyle: {
      '--resizable-split-pane-primary-width': vertical ? '' : `${width}px`,
      ...(vertical && { '--resizable-split-pane-primary-height': `${width}px` }),
      '--resizable-split-pane-secondary-track': secondaryTrack,
      ...gridTracks(vertical, width, config.handleWidth, secondaryTrack),
    },
  };
}
