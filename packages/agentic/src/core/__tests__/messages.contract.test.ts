import { expect, test } from 'vitest';
import { PAGE_CAPABILITIES } from '../index.js';
import { toAgUiTool } from '../ag-ui.js';

const expectedDescription = 'Open, bring up, show me, or go to a published UI screen or entity, including a plugin or skill. Use its published entity target; loading guidance is for requests to use or apply it.\n\nMove to another page, named by its data-agent-page id. Only pages the host has published are reachable; arbitrary URLs are refused. Returns which page was showing before and after, and how many controls each publishes — call page.find_elements again afterwards, since every handle you hold may belong to the page you just left. Navigation scrolls a uniquely resolved entity control into view without activating it and returns its target state. A returned nextAction is a discovery query: discover and click the details handle to expand it. Verify the click\'s after.expanded state before reporting success; use page.find_elements with withState if inconclusive.';

const expectedRoutingHint = 'Navigate to a published page or entity with {page, entity?, query?}. Call navigation.open with {page, item, tab?} to select a row.\n\n';

// REGRESSION: fails if page.navigate's description reverts to "another page of this site".
test('navigation describes a neutral page and the host can replace its descriptor copy', () => {
  const navigation = PAGE_CAPABILITIES.find(capability => capability.id === 'page.navigate');
  if (!navigation) throw new Error('Missing page navigation descriptor');
  expect(navigation.description).toBe(expectedRoutingHint + expectedDescription);
  expect(navigation.description).toContain('Move to another page,');
  const hostDescriptor = { ...navigation, description: 'Move to another published workspace view.' };
  expect(toAgUiTool({ capability: hostDescriptor }).description).toBe(hostDescriptor.description);
  expect(navigation.description).toBe(expectedRoutingHint + expectedDescription);
});
