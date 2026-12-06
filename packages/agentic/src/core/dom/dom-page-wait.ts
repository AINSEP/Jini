import type { AgentElementDescriptor } from '@jini-ai/core/agent-handles';
import type { PageWaitInput, PageWaitStatus } from '../page-driver.js';
import { normalizeAgentLabel } from '../guards.js';
import { publishedText } from './publication-filter.js';
import type { DomPageDriverRequired } from './dom-page-driver.js';

interface PageWaitScope {
  readonly root: DomPageDriverRequired['root'];
  readonly hasHandle: (required: { handle: string }) => boolean;
  readonly elements: () => readonly AgentElementDescriptor[];
  readonly publishedNodes: (() => readonly Element[]) | undefined;
}

function searchText({ text }: { text: string }): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function visibleText({ root, publishedNodes }: PageWaitScope): string {
  // Restricted surfaces can only read text inside their published regions, not their whole root.
  if (publishedNodes) return publishedNodes().map(element => publishedText({ element })).join(' ');
  if (root instanceof Element) return publishedText({ element: root });
  return Array.from(root.children).map(element => publishedText({ element })).join(' ');
}

function targetVisible({ scope, target }: { scope: PageWaitScope; target: PageWaitInput['target'] }): boolean {
  if ('handle' in target) return scope.hasHandle(target);
  if ('text' in target) return searchText({ text: visibleText(scope) }).includes(searchText(target));
  const name = searchText({ text: target.name });
  return scope.elements().some(element =>
    element.role === target.role && searchText(normalizeAgentLabel({ raw: element.label })) === name);
}

function watchCondition(
  { root, ready, timeoutMs }: { root: PageWaitScope['root']; ready: () => boolean; timeoutMs: number },
  { signal }: { signal?: AbortSignal } = {},
): Promise<PageWaitStatus> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      observer.disconnect();
      signal?.removeEventListener('abort', abort);
      root.removeEventListener('transitionend', changed);
      root.removeEventListener('animationend', changed);
    };
    const abort = (): void => { stop(); reject(signal!.reason); };
    const inspect = ({ deadline }: { deadline: boolean }): void => {
      try {
        const found = ready();
        if (!found && !deadline) return;
        stop();
        resolve(found ? 'found' : 'timed_out');
      } catch (refusal) {
        stop();
        reject(refusal);
      }
    };
    const changed = (): void => inspect({ deadline: false });
    const observer = new MutationObserver(changed);
    const timer = setTimeout(() => inspect({ deadline: true }), timeoutMs);
    observer.observe(root, { attributes: true, childList: true, characterData: true, subtree: true });
    // CSS-only visibility changes need not mutate the DOM.
    root.addEventListener('transitionend', changed);
    root.addEventListener('animationend', changed);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function waitForDomTarget(
  { scope, input }: { scope: PageWaitScope; input: PageWaitInput },
  options: { signal?: AbortSignal } = {},
): Promise<PageWaitStatus> {
  options.signal?.throwIfAborted();
  const ready = (): boolean => targetVisible({ scope, target: input.target }) === (input.state === 'visible');
  if (ready()) return 'found';
  if (input.timeoutMs === 0) return 'timed_out';
  options.signal?.throwIfAborted();
  return watchCondition({ root: scope.root, ready, timeoutMs: input.timeoutMs }, options);
}
