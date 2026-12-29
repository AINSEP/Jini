import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {

  "collections_entry_create": {
    title: "Create a collection record",
    search: {
      keywords: "collection entry create draft new record item data fields add product event testimonial content",
      queries: [
        "How do I add a new entry to a collection?",
        "Can you create a draft record under the 'Testimonials' type?",
        "I need to add a new item with these field values.",
        "How do I make a new collection entry that isn't published yet?",
        "Can you create an entry but keep it as a draft for now?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },

  "collections_entry_list": {
    title: "List saved collection records",
    search: {
      keywords: "collection entries records items list browse all inventory ids slugs products draft content",
      queries: [
        "Show me all the entries for our 'Product' collection.",
        "What draft entries do we have in this collection type?",
        "Can I see a list of every entry, including unpublished ones?",
        "I want to browse the Collections list like the admin screen shows.",
        "What are the ids and slugs for entries under this content type?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },

  // Products and listings are operator vocabulary for collection entries.
  "collections_entry_publish": {
    title: "Publish a collection record",
    summary: "This makes the selected collection record public.",
    search: {
      keywords: "collection entry publish live public release draft product listing visible time go post article products",
      queries: [
        "How do I make this draft entry go live?",
        "Can you publish this collection item?",
        "I want this entry visible on the site now.",
        "How do I flip a draft to published status?",
        "Can you set the publish date on this entry to right now?",
      ],
    },
    approval: { class: 'publish', confirmation: 'plan' },
  },

  "collections_entry_unpublish": {
    title: "Take a collection record offline",
    search: {
      keywords: "collection entry unpublish hide retract offline take down item product listing keep draft post",
      queries: [
        "How do I take this entry down without deleting it?",
        "Can you pull this published item back to unpublished?",
        "I want to hide this entry from the site but keep it around.",
        "Hide this published product listing and keep its fields.",
        "Can you unpublish this collection item temporarily?",
        "How do I revert something back to draft after publishing it?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },

  "collections_entry_update": {
    title: "Edit an existing collection record",
    search: {
      keywords: "collection entry record item edit change save update field values title version content value",
      queries: [
        "How do I change the title on an existing collection entry?",
        "I need to update some fields on this entry without touching the rest.",
        "Can you fix the field values on this record?",
        "How do I edit an entry's data — will it fail if my version is out of date?",
        "I want to update just the fields I changed, not the whole entry.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
