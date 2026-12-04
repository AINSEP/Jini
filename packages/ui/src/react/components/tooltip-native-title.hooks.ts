import { useCallback, useRef, type MutableRefObject } from 'react';

interface SuppressedTitle {
  target: HTMLElement;
  title: string;
  observer?: MutationObserver;
  label?: string;
}

function contributesName(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return Boolean(node.textContent?.trim());
  if (!(node instanceof Element) || node.matches('[aria-hidden="true"], [hidden]')) return false;
  if (node.matches('[aria-label]:not([aria-label=""]), [aria-labelledby], img[alt]:not([alt=""])')) return true;
  return Array.from(node.childNodes).some(contributesName);
}

function hasContentName(target: HTMLElement): boolean {
  return target.matches('button, a[href], [role="button"], [role="link"]')
    && Array.from(target.childNodes).some(contributesName);
}

function fallbackLabel(target: HTMLElement, title: string): string | undefined {
  // With the title removed, an otherwise unnamed control still needs its fallback name.
  // Keep authored names (including visible button content and associated labels) in charge.
  if (!target.matches('button, a[href], input, select, textarea, [role="button"], [role="link"]')) return;
  if (target.matches('[aria-label]:not([aria-label=""]), [aria-labelledby], [alt]:not([alt=""])')) return;
  if ('labels' in target && (target.labels as NodeList | null)?.length) return;
  if (hasContentName(target) || target.matches('input:is([type="submit"], [type="reset"], [type="button"][value]:not([value=""]))')) return;
  return title;
}

function stillSuppressed({ target, observer }: SuppressedTitle): boolean {
  if (observer) return target.getAttribute('title') === '';
  return document.contains(target) && !target.hasAttribute('title');
}

function releaseTitle(suppressed: SuppressedTitle, restore: boolean) {
  const { target, title, observer, label } = suppressed;
  const hostChanged = Boolean(observer?.takeRecords().length);
  observer?.disconnect();
  if (label !== undefined && target.getAttribute('aria-label') === label) target.removeAttribute('aria-label');
  if (restore && !hostChanged && stillSuppressed(suppressed)) {
    target.setAttribute('title', title);
  }
}

/** Swaps a target's native `title` out while its tooltip is in play, so the two never double up. */
export function useNativeTitleSuppression(onTitleMutation: MutableRefObject<(target: HTMLElement) => void>) {
  const current = useRef<SuppressedTitle | null>(null);

  const restoreNativeTitle = useCallback(() => {
    if (current.current) releaseTitle(current.current, true);
    current.current = null;
  }, []);

  const suppressNativeTitle = useCallback((target: HTMLElement, trackChanges = false) => {
    if (current.current?.target === target) return;
    restoreNativeTitle();
    const title = target.getAttribute('title');
    if (!title) return;

    if (!trackChanges) {
      target.removeAttribute('title');
      current.current = { target, title };
      return;
    }

    // An empty title suppresses the browser bubble and lets us observe a host removing it.
    const label = fallbackLabel(target, title);
    if (label !== undefined) target.setAttribute('aria-label', label);
    target.setAttribute('title', '');
    const observer = new MutationObserver(() => {
      if (current.current?.observer !== observer) return;
      releaseTitle(current.current, false);
      current.current = null;
      onTitleMutation.current(target);
    });
    observer.observe(target, { attributes: true, attributeFilter: ['title'] });
    current.current = { target, title, observer, ...(label === undefined ? {} : { label }) };
  }, [onTitleMutation, restoreNativeTitle]);

  const readTitle = useCallback((target: HTMLElement) => {
    const suppressed = current.current;
    return suppressed?.target === target && target.getAttribute('title') === ''
      ? suppressed.title : target.getAttribute('title');
  }, []);

  return { restoreNativeTitle, suppressNativeTitle, readTitle };
}
