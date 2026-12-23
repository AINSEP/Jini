import { useEffect, useState } from 'react';
import type { AppRenderer } from '@mcp-ui/client';

type Renderer = typeof AppRenderer;
type RendererState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; Renderer: Renderer };

const importRenderer = () => import('@mcp-ui/client');

export function useMcpUiRenderer(loadRenderer = importRenderer) {
  const [state, setState] = useState<RendererState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { AppRenderer: Renderer } = await loadRenderer();
        if (active) setState({ status: 'ready', Renderer });
      } catch {
        if (active) setState({ status: 'failed' });
      }
    }
    void load();
    return () => { active = false; };
  }, [attempt, loadRenderer]);

  function retry() {
    setState({ status: 'loading' });
    setAttempt(previous => previous + 1);
  }
  return { state, retry };
}
