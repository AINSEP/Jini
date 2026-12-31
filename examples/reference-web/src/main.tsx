import { useEffect, useState } from 'react';
import { mountReferenceRenderer } from './renderer-root.js';
import { A2uiLab } from './A2uiLab.js';
import { AgentLab } from './AgentLab.js';
import { App } from './App.js';
import { McpUiLab } from './McpUiLab.js';
import { McpUiOfficialSwapLab } from './McpUiOfficialSwapLab.js';
import { WebMcpLab } from './WebMcpLab.js';
import './remixicon.css';
import '@jini-ai/chat/react/styles/screens.css';
import './styles.css';

/**
 * Hash routing, deliberately hand-rolled.
 *
 * The playground needs a handful of top-level pages — the app shell and the plain React pages
 * various `@jini-ai/*` surfaces are proven against — and a router dependency would be a real
 * dependency in an example whose whole job is to show what depending on `@jini-ai/*` looks like.
 */
function currentRoute(): string {
  return globalThis.location.hash.replace(/^#\/?/, '');
}

function Playground() {
  const [route, setRoute] = useState(currentRoute);

  useEffect(() => {
    const onHashChange = () => setRoute(currentRoute());
    globalThis.addEventListener('hashchange', onHashChange);
    return () => globalThis.removeEventListener('hashchange', onHashChange);
  }, []);

  if (route === 'agent-lab') return <AgentLab />;
  if (route === 'a2ui-lab') return <A2uiLab />;
  if (route === 'webmcp-lab') return <WebMcpLab />;
  if (route === 'mcpui-lab') return <McpUiLab />;
  if (route === 'mcpui-official-swap-lab') return <McpUiOfficialSwapLab />;
  return <App />;
}

mountReferenceRenderer({ app: <Playground />, title: 'The Jini playground could not open.' });
