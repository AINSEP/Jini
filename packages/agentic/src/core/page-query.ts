import { ToolInputError } from '@jini-ai/core';
import { isValidElementHandle } from '@jini-ai/core/agent-handles';
import { normalizeAgentLabel } from './guards.js';
import type { PageDriver, PageQuery } from './page-driver.js';

// Only identity and class selectors on the matched element are allowed. Attribute,
// state and relational selectors could disclose information outside the published text.
const compoundSelector = /^(?:(?:[a-z][\w-]*|\*)(?:[.#](?:--|-?[a-z_])[\w-]*)*|(?:[.#](?:--|-?[a-z_])[\w-]*)+)$/i;
const maxMatches = 50;

function parseQuery(input: Record<string, unknown>): PageQuery {
  const { selector, text } = input;
  // One search mode per call keeps the match rule unambiguous.
  if ((selector === undefined) === (text === undefined)) {
    throw new ToolInputError({ message: 'Supply exactly one of selector or text.' });
  }
  const term = String(selector ?? text).trim();
  if (term.length === 0 || term.length > 500) {
    throw new ToolInputError({ message: 'Use a search term of 1 to 500 characters.' });
  }
  if (selector === undefined) return { text: term.toLowerCase() };
  // No brackets or pseudo-classes can reach the browser selector engine.
  if (!compoundSelector.test(term)) {
    throw new ToolInputError({ message: 'Use a single CSS selector made of a tag, classes or an ID.' });
  }
  return { selector: term };
}

export async function queryPageElements(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
  { signal }: { signal?: AbortSignal } = {},
) {
  signal?.throwIfAborted();
  if (!driver.queryElements) throw new ToolInputError({ message: 'This page does not offer page.query' });
  const found = await driver.queryElements(parseQuery(input));
  signal?.throwIfAborted();
  const valid = found.filter(({ handle }) => isValidElementHandle({ handle }));
  const elements = valid.slice(0, maxMatches).map(({ handle, role, page, label }) => {
    const safeLabel = normalizeAgentLabel({ raw: label });
    return { handle, role, page, label: safeLabel.text, labelTruncated: safeLabel.truncated };
  });
  return { elements, truncated: valid.length > maxMatches, untrustedFields: ['elements[].label'] };
}
