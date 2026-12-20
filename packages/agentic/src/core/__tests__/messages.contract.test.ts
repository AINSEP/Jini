import { expect, test } from 'vitest';
import { PAGE_CAPABILITIES } from '../index.js';
import { toAgUiTool } from '../ag-ui.js';

const expectedDescription = "Move to another page, named by its published ID.\nUse when: You want to open a published UI page or entity, including a plugin or skill.\nDon't use when: You want to open a listed page and select a row by ID. Use navigation.open.\nArguments: pass page, a published data-agent-page ID from page.find_elements or navigation.list. Pass entity with type and id or query with the host's declared parameters when the page supports them.\nReturns: navigatedTo, before and after snapshots with page and elementCount, and any route fields such as path and nextAction supplied by the driver. An entity request also includes selection and may include target with the resolved control's state. If the driver returns a details nextAction, discover its handle with page.find_elements and use page.click if the user wants it expanded.\nSide effects: Changes the view. If a follow-up entity control is identified unambiguously, scrolls to it without clicking. Use page.find_elements again to refresh handles after moving.\nFails when: ToolInputError for invalid schema or an unpublished page. The handler throws Error for malformed entity fields or an unsupported entity or query target. The driver can refuse an unknown destination, missing entity or invalid route parameter.\nKeywords: open page, navigate, entity screen\nExample requests: \"Open the details for that record.\", \"Take me to the plugin screen.\"";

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
