import { useEffect, useState } from 'react';
import type { AppRenderer } from '@mcp-ui/client';
import { DEFAULT_INITIALIZED_TIMEOUT_MS } from './useMcpUiHost.js';

type Renderer = typeof AppRenderer;
type RendererState =
  | { status: 'loading' }
  | { status: 'failed'; error: unknown; timedOut: boolean; repeated: boolean }
  | { status: 'ready'; Renderer: Renderer };

const importRenderer = () => import('@mcp-ui/client');
/** Renderers already loaded, per loader, so a later view starts ready instead of flashing "Loading". */
const loadedRenderers = new WeakMap<typeof importRenderer, Renderer>();

function initialState(loadRenderer: typeof importRenderer): RendererState {
  const Renderer = loadedRenderers.get(loadRenderer);
  return Renderer ? { status: 'ready', Renderer } : { status: 'loading' };
}

/** Loads the view renderer; a load still pending after `timeoutMs` ends in `failed`. A non-finite limit sets none. */
export function useMcpUiRenderer(
  loadRenderer = importRenderer,
  { timeoutMs = DEFAULT_INITIALIZED_TIMEOUT_MS }: { timeoutMs?: number | undefined } = {},
) {
  const [state, setState] = useState<RendererState>(() => initialState(loadRenderer));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const loaded = loadedRenderers.get(loadRenderer);
    if (loaded) {
      setState(current => current.status === 'ready' ? current : { status: 'ready', Renderer: loaded });
      return;
    }
    let active = true;
    const fail = (error: unknown, timedOut: boolean) => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      setState({ status: 'failed', error, timedOut, repeated: attempt > 0 });
    };
    // A timer reads Infinity or NaN as no delay at all.
    const timer = Number.isFinite(timeoutMs)
      ? setTimeout(() => fail(new Error(`No response within ${timeoutMs}ms`), true), timeoutMs) : undefined;
    async function load() {
      try {
        const { AppRenderer: Renderer } = await loadRenderer();
        loadedRenderers.set(loadRenderer, Renderer);
        if (!active) return;
        clearTimeout(timer);
        setState({ status: 'ready', Renderer });
      } catch (error) {
        fail(error, false);
      }
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [attempt, loadRenderer, timeoutMs]);

  function retry() {
    setState({ status: 'loading' });
    setAttempt(previous => previous + 1);
  }
  return { state, retry };
}
