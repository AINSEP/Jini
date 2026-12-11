/** Model-facing defaults. Hosts can replace descriptions in the existing CapabilityDef
 * descriptors before projecting tools; canonical descriptor IDs and policy remain unchanged. */
export const defaultAgenticMessages = {
  // Keep action phrasing separate from the replaceable contract and verification guidance below.
  pageNavigateDescription: () =>
    'Navigate to a published page or entity with {page, entity?, query?}. Call navigation.open with {page, item, tab?} to select a row.\n\n' +
    'Pass a data-agent-page ID from page.find_elements. To resolve a published entity route, pass entity with its type and id. For example, use the published entity target to show a plugin or skill and load its guidance when asked to use or apply it. Use navigation.route with {route} when you have a path from the host route table. This tool refuses unpublished page IDs, arbitrary URLs, and entity or query arguments on pages that do not support them. Returns navigatedTo and before and after snapshots with the page ID when available and the published element count. Entity navigation can also return selection, target state, and nextAction. A uniquely resolved control is scrolled into view without activation. Run page.find_elements again after navigation to get current handles. If nextAction asks you to find a details control, use its discovery query, click the handle, and check after.expanded. If the click result is inconclusive, call page.find_elements with withState.',
};
