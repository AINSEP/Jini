import type { PublishedPageAction, PublishedPageElement, PagePublication } from '@jini-ai/core/contracts/site/agentic-core';

/** Auto never bypasses human confirmation for form operations. Pure and runtime-neutral. */
export function pageActionNeedsConfirmation({ capabilityId, element }: { capabilityId: string; element?: PublishedPageElement | undefined }, _options = {}): boolean {
  return ['page.fill', 'page.clear', 'page.select_option', 'page.set_checked'].includes(capabilityId) || (capabilityId === 'page.click' && element?.action === 'submit');
}

type TargetRule = readonly PublishedPageAction[] | 'published' | 'no-target';

/** Action classes a published element must carry before an automatic page tool may target it.
 * Automatic clicks are reviewed UI operations; anchors must use validated navigation, so a click
 * never reaches an element published only as `navigate`. Tools absent here cannot use a published handle. */
const PUBLISHED_ACTION_CLASSES: ReadonlyMap<string, TargetRule> = new Map<string, TargetRule>([
  ['page.navigate', 'no-target'], ['page.find_elements', 'no-target'], ['page.query', 'no-target'],
  ['page.highlight', 'published'], ['page.scroll_to', 'published'], ['page.scroll', 'published'],
  ['page.wait_for', 'published'], ['page.read_text', 'published'],
  ['page.fill', ['fill']], ['page.clear', ['fill']], ['page.select_option', ['select']], ['page.set_checked', ['fill']],
  ['page.click', ['menu', 'tab', 'accordion', 'carousel', 'media', 'submit']],
]);

/** Whether `capabilityId` may act on `element` under a server-issued manifest. Navigation and
 * discovery need no published element; every other gated tool needs one of its reviewed classes.
 * @complexity O(1). */
export function pageActionPublishedForTarget({ capabilityId, element }: { capabilityId: string; element?: PublishedPageElement | undefined }, _options = {}): boolean {
  const allowed = PUBLISHED_ACTION_CLASSES.get(capabilityId);
  if (allowed === 'no-target') return true;
  // These effects are not authorized by any visitor publication class unless explicitly reviewed.
  if (!allowed || !element) return false;
  return allowed === 'published' || allowed.includes(element.action);
}

/** The manifest element a page-tool call addresses by its `handle` argument, if any.
 * @complexity O(e) in published elements. */
export function findPublishedPageElement({ input, publication }: { input: unknown; publication: PagePublication }, _options = {}): PublishedPageElement | undefined {
  const handle = (input as Record<string, unknown> | null)?.handle;
  return publication.elements.find(element => element.handle === handle);
}

/** Server-issued action classes determine both eligibility and forced confirmation: resolves the
 * addressed element from the publication, then applies {@link pageActionNeedsConfirmation}.
 * @complexity O(e) in published elements. */
export function publishedPageActionNeedsConfirmation({ capabilityId, input, publication }: { capabilityId: string; input: unknown; publication: PagePublication }, _options = {}): boolean {
  return pageActionNeedsConfirmation({ capabilityId, element: findPublishedPageElement({ input, publication }) });
}
