import { useLayoutEffect, useRef } from 'react';
import { z } from 'zod';
import cartSource from '../../sample-projects/bug-hunt/src/cart.js?raw';
import cartTest from '../../sample-projects/bug-hunt/test/cart.test.js?raw';

interface ProjectPreviewProps {
  usePreviewStorageHook?: typeof usePreviewStorage;
  projectId: 'starter-site' | 'bug-hunt';
}

const snapshot = z.object({
  draft: z.string(), added: z.array(z.string()), checked: z.array(z.boolean()),
});

// The opaque preview cannot use sessionStorage. Only exchange its two list snapshots,
// replying on the requesting document's port so navigation cannot redirect a reply.
function usePreviewStorage() {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    function receive(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== 'null') return;
      const page = event.data?.samplePage;
      if (page !== 'sunday-list' && page !== 'notes') return;
      const key = 'jini.preview.v1.' + page;
      try {
        const port = event.ports[0];
        if (port) {
          port.postMessage(snapshot.safeParse(JSON.parse(sessionStorage.getItem(key) ?? 'null')).data);
          port.close();
        } else {
          const saved = snapshot.safeParse(event.data.snapshot);
          if (saved.success) sessionStorage.setItem(key, JSON.stringify(saved.data));
        }
      } catch {
        // Storage can be unavailable in private browsing.
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  return frame;
}

export function ProjectPreview({ usePreviewStorageHook = usePreviewStorage, projectId }: ProjectPreviewProps) {
  const frame = usePreviewStorageHook();
  if (projectId === 'starter-site') {
    return (
      <div className="browser-preview">
        <div className="browser-chrome">
          <span className="traffic-lights" aria-hidden="true"><i /><i /><i /></span>
          <div className="address-bar">
            <span>⌕</span>
            <code>sample.local/starter-site</code>
          </div>
          <span className="preview-live"><i /> Live</span>
        </div>
        <iframe
          ref={frame}
          title="Starter Site live preview"
          src="/sample-preview/starter-site/index.html"
          sandbox="allow-scripts"
        />
      </div>
    );
  }

  return (
    <div className="code-preview">
      <div className="code-tabs">
        <span className="active">src/cart.js</span>
        <span>test/cart.test.js</span>
        <b>Intentional failing test</b>
      </div>
      <div className="code-columns">
        <pre><code>{cartSource}</code></pre>
        <pre><code>{cartTest}</code></pre>
      </div>
    </div>
  );
}
