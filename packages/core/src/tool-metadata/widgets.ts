import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

/** widgets registration declarations; shared placement rationale is in the host aggregator. */
export const toolMetadata = {
  // --- widgets -------------------------------------------------------------------------------------
  "widgets_bind_region": {
    title: "Set up a widget area",
    search: {
      keywords: "widget sidebar footer region area slot bind set up empty theme place put add section",
      queries: [
        "How do I set up a new widget area?",
        "Can you bind a new region key for widgets?",
        "If I bind a region that already exists, does it create a duplicate?",
        "I want to create an empty widget slot to fill later.",
        "How do I register a new widget region on the theme?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "widgets_create_instance": {
    title: "Create a reusable widget",
    search: {
      keywords: "widget gallery images photos grid carousel masonry create new library block configuration add sidebar footer",
      queries: [
        "Can you create a new widget?",
        "How do I make a new widget instance with a specific config?",
        "If I create a widget, does it automatically show up on the site?",
        "I want to set up a new widget of a certain type.",
        "Can you validate a widget's config against its schema when creating it?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "widgets_get_instance": {
    title: "Read one widget’s usage",
    search: {
      keywords: "widget read details current settings where used which pages placements embed usage view one existing use uses banner",
      queries: [
        "Where is this widget actually being used on the site?",
        "Can you show me one widget's config and everywhere it's placed?",
        "I want to see a widget's current state plus its region placements.",
        "Is this widget embedded inline anywhere?",
        "Can you show me the full details for a single widget instance?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "widgets_get_region": {
    title: "Read a widget area",
    search: {
      keywords: "widget region read current placements sidebar broken existing slots version order view",
      queries: [
        "What widgets are placed in this specific region?",
        "Can you show me if any widget in this region is broken?",
        "I need the current version of a region before I update its placements.",
        "What's actually filling the sidebar widget area right now?",
        "Is a widget in this region missing or the wrong type?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "widgets_insert_embed": {
    title: "Embed a widget in content",
    search: {
      keywords: "widget embed insert add append inline post entry body document content put",
      queries: [
        "Can you embed a widget inside this post's body?",
        "How do I add an inline widget to a page's content?",
        "Put this photo gallery inside the body of my draft.",
        "What happens if I try to embed too many widgets in one document?",
        "Append this gallery at the end of the post.",
        "Can I put a widget inside another widget?",
        "How do I insert a widget reference into the middle of a page?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "widgets_list_instances": {
    title: "List saved widgets",
    search: {
      keywords: "widgets library list browse existing blocks filter active widget configuration types placed",
      queries: [
        "What widgets do we have set up on the site?",
        "Can you show me only active widgets, not trashed ones?",
        "I want to filter widgets by type.",
        "Show me every widget instance and its current config.",
        "What widgets are currently active in the workspace?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "widgets_list_regions": {
    title: "List bound widget areas",
    search: {
      keywords: "widget regions areas slots sidebar footer available list bound theme locations inventory",
      queries: [
        "What widget regions are currently bound on the site?",
        "Can you show me each region and how many widgets are placed there?",
        "I want to see which theme areas have widgets assigned.",
        "List the bound widget areas for the active theme.",
        "What widget slots exist right now?",
        "Are there any regions that got orphaned after a theme switch?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "widgets_remove_embed": {
    title: "Remove an inline widget",
    search: {
      keywords: "widget embed remove delete take out inline post body entry placement",
      queries: [
        "Can you remove this inline widget from the page body?",
        "How do I delete one embedded widget without deleting the widget itself?",
        "I want to take out a widget embed by its placement id.",
        "Can you pull a widget out of the page content?",
        "How do I remove an inline widget slot from an entry?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "widgets_reorder_embeds": {
    title: "Reorder inline widget assignments",
    search: {
      keywords: "widget embed reorder rearrange existing slots change order position swap document",
      queries: [
        "Can you swap which widget shows in each embed slot?",
        "How do I change the widgets assigned to existing embed slots without changing the layout?",
        "I want to reassign what fills each inline widget spot in a document.",
        "Swap the gallery and testimonial widgets already in this article.",
        "Do I need to specify a widget for every single slot, or can I skip some?",
        "Can this add new embed slots, or only reshuffle existing ones?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "widgets_set_region_placements": {
    title: "Set widgets in a region",
    search: {
      keywords: "widget region replace set whole list sidebar footer header bulk reorder placements update",
      queries: [
        "How do I change which widgets show up in the sidebar?",
        "Can you replace the whole list of widgets in this region?",
        "What happens if I reference a widget that's trashed in the placement list?",
        "Replace the old footer widget placements with these three.",
        "How do I reorder or swap out widgets in a region all at once?",
        "I need to see the current placements before I overwrite them, right?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "widgets_trash_instance": {
    title: "Move a widget to Trash",
    search: {
      keywords: "widget delete remove trash soft recover instance library placeholder take off footer sidebar header",
      queries: [
        "Can you delete this widget?",
        "What happens to the places this widget is used if I trash it?",
        "How do I remove a widget instance — is it a hard delete?",
        "Can I trash a widget even if it's currently placed somewhere?",
        "Move this old widget from the library into Trash.",
        "Is there a way to permanently purge a widget, or just trash it?",
      ],
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "widgets_update_instance": {
    title: "Change saved widget settings",
    search: {
      keywords: "widget update edit change config settings instance images layout content saved",
      queries: [
        "Can you change the settings on this existing widget?",
        "How do I edit a widget's config?",
        "Change the gallery columns on this saved widget.",
        "I want to replace a widget's configuration entirely.",
        "How do I update the content inside a widget instance?",
        "Can I change what type this widget is?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
