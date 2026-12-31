import { inlineScreenAssets, type ScreenAssets } from '../../offline-assets.js';
import { ToolInputError } from '@jini-ai/core';
import { diagnosticLabel, rejectInput } from '../../commands/input.js';
import type { CaptureDeadline } from './deadline.js';

export interface CaptureViewport {
  readonly width: number;
  readonly height: number;
}

const OFFLINE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
const POLICY_MARKER = 'data-jini-capture-policy';
const ACTIVE_DOCUMENT_CONTENT = 'script,iframe,frame,object,embed,meta[http-equiv="refresh" i]';

function captureHtml(html: string): string {
  // Make the offline policy the very first head node, including for a host-supplied complete document.
  const policy = `<meta ${POLICY_MARKER} http-equiv="Content-Security-Policy" content="${OFFLINE_POLICY}">`;
  return `<!doctype html>${policy}${html.replace(/^\s*<!doctype html\s*>/iu, '')}`;
}

export function createCaptureFrame({ document, html, assets, viewport }: {
  assets?: ScreenAssets | undefined;
  document: Document;
  html: string;
  viewport: CaptureViewport;
}): HTMLIFrameElement {
  const frame = document.createElement('iframe');
  // The parent needs layout access, but scripts, form submission and document navigation stay sandboxed.
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = `position:fixed;left:-30000px;top:0;width:${viewport.width}px;height:${viewport.height}px;border:0;pointer-events:none`;
  const source = inlineScreenAssets({ html, assets, document });
  if (source.length > 4_000_000) throw new ToolInputError({ message: 'The offline capture document exceeds the HTML size budget.' });
  frame.srcdoc = captureHtml(source);
  return frame;
}

function loadedDocument(frame: HTMLIFrameElement, screenId?: string): Document {
  const doc = frame.contentDocument;
  if (!doc?.head?.querySelector(`meta[${POLICY_MARKER}]`) || !doc.body) {
    throw new ToolInputError({ message: 'The offline capture document did not load.' });
  }
  if (doc.querySelector(ACTIVE_DOCUMENT_CONTENT)) {
    // Measurement diagnostics identify the pinned screen; PNG capture keeps its existing error.
    if (screenId !== undefined) rejectInput('canvas.document.unsafe', `Screen ${diagnosticLabel(screenId)} contains blocked active content.`);
    throw new ToolInputError({ message: 'Capture requires a script-free document without embedded browsing contexts.' });
  }
  return doc;
}

export async function loadCaptureFrame({ body, frame, deadline, screenId }: {
  body: HTMLElement;
  frame: HTMLIFrameElement;
  deadline: CaptureDeadline;
  screenId?: string;
}): Promise<Document> {
  const events = new AbortController();
  const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true, signal: events.signal }));
  try {
    body.append(frame);
    await deadline.wait(loaded);
    return loadedDocument(frame, screenId);
  } finally {
    events.abort();
  }
}
