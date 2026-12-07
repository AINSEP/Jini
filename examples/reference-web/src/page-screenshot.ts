import { ToolInputError } from '@jini-ai/core';
import { resolveHandleSelector } from '@jini-ai/core/agent-handles';
import type { CapturePageScreenshot } from '@jini-ai/core/contracts/site/agentic-dom';
import { createDriverPagePort, type DriverPagePort } from '@jini-ai/agentic/dom';
import type { PageDriver } from '@jini-ai/agentic';
import { getDesktopBridge, type JiniPlaygroundDesktopBridge } from './desktop-bridge.js';

type CaptureNative = NonNullable<JiniPlaygroundDesktopBridge['captureScreenshot']>;

function visibleRect({ element }: { element: Element }): { x: number; y: number; width: number; height: number } {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const view = element.ownerDocument.defaultView;
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  const width = Math.min(view?.innerWidth ?? 0, Math.ceil(right)) - x;
  const height = Math.min(view?.innerHeight ?? 0, Math.ceil(bottom)) - y;
  if (width < 1 || height < 1) throw new ToolInputError({ message: 'The screenshot handle is outside the viewport. Use page.scroll_to first.' });
  return { x, y, width, height };
}

function captureRegion({ root, handle }: { root: HTMLElement; handle: string }): ReturnType<typeof visibleRect> {
  const matches = root.querySelectorAll(resolveHandleSelector({ handle }));
  const element = matches[0];
  if (matches.length !== 1 || !element || element.closest('[data-agent-private],[data-agent-personalized]')) {
    throw new ToolInputError({ message: 'The screenshot target changed. Inspect the page for a current published handle.' });
  }
  return visibleRect({ element });
}

function bindDesktopPageScreenshot(
  { root, capture }: { root: HTMLElement; capture: CaptureNative },
): CapturePageScreenshot {
  return async ({ handle, fullPage }, { signal } = {}) => {
    signal?.throwIfAborted();
    const request = handle ? { rect: captureRegion({ root, handle }) } : fullPage ? { fullPage } : {};
    try {
      return await capture(request);
    } catch {
      signal?.throwIfAborted();
      throw new ToolInputError({ message: 'The desktop app could not capture this area. Try the visible viewport or a smaller region.' });
    }
  };
}

export function createLabPagePort({ root, driver }: { root: HTMLElement; driver: PageDriver }): DriverPagePort {
  const capture = getDesktopBridge()?.captureScreenshot;
  const captureScreenshot = capture ? bindDesktopPageScreenshot({ root, capture }) : undefined;
  return createDriverPagePort({ driver }, { captureScreenshot });
}
