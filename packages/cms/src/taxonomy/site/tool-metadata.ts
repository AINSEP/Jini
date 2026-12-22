import type { ToolMetadataById } from '@jini-ai/core';
import type { ToolApprovalPolicy } from '@jini-ai/core/contracts/site/tool-metadata-approval-policy';

/** taxonomy registration declarations; shared placement rationale is in the host's tool-metadata index. */
export const toolMetadata = {
  "taxonomy_get_term": {
    title: "Read one tag or category",
    search: {
      keywords: "term tag category details parent taxonomy id read one status",
      queries: [
        "What is the parent of this category?",
        "Look up the details for this tag id.",
        "Show the name and current status of this taxonomy term.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },

  // --- taxonomy -----------------------------------------------------------------------------------
  "taxonomy_assign_terms": {
    title: "Add tags to content",
    search: {
      keywords: "tag tags label labels categorize category categories assign article post topic add",
      queries: [
        "Can you tag this post with a couple categories?",
        "How do I assign tags to a piece of content?",
        "If I assign the same tag twice, does it duplicate?",
        "Add the existing Finance category to this article.",
        "How do I attach existing terms to a collection entry?",
        "Can this remove tags too, or only add them?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "taxonomy_create_taxonomy": {
    title: "Create a taxonomy group",
    search: {
      keywords: "taxonomy category group tags create new hierarchy flat grouping content labels system",
      queries: [
        "Can you create a new tag group?",
        "How do I set up a new hierarchical category taxonomy?",
        "I want a flat taxonomy for simple tags, not a nested one.",
        "Can you add a brand-new taxonomy to the workspace?",
        "How do I create a new grouping system for content?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "taxonomy_create_term": {
    title: "Create a tag or category",
    search: {
      keywords: "tag category term topic create new label subcategory taxonomy parent",
      queries: [
        "Can you add a new tag under this taxonomy?",
        "How do I create a subcategory under an existing category?",
        "Can you add a term with a parent — does it check the parent is in the same taxonomy?",
        "I want to add a new term to our category list.",
        "How do I create a new tag term?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Execution requires the existing human confirmation flow.
  "taxonomy_execute_merge_term": {
    title: 'Merge these terms',
    summary: 'This moves content to the destination term, removes duplicate assignments, and retires the source term.',
    search: {
      keywords: "tag category term merge combine execute confirm apply move consolidate replace assignments run confirmed proceed",
      queries: [
        "Merge the old News category into Announcements.",
        "Go ahead and combine these two tags after I confirm.",
        "Move all posts tagged with the old term to the surviving tag.",
      ],
    },
    approval: { class: 'delete', confirmation: 'plan' },
  },
  "taxonomy_get_assigned_terms": {
    title: "Read tags on an item",
    search: {
      keywords: "assigned tags categories content post page collection item labels list show which does this have terms of",
      queries: [
        "Which tags does this post have?",
        "Show assigned categories for this page.",
        "Read assigned taxonomy terms for this collection entry.",
        "What categories are on this post?",
        "Show the names of the terms already attached to this content.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "taxonomy_list": {
    title: "List tags and categories",
    search: {
      keywords: "tags categories taxonomies topics labels list structure hierarchy inventory terms",
      queries: [
        "What categories and tags do we have?",
        "Can you show me all our taxonomies and their terms?",
        "I want to see the full category and tag structure.",
        "What terms exist under each taxonomy?",
        "Show me everything on the Categories and Tags screen.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "taxonomy_plan_merge_term": {
    title: "Preview a term merge",
    search: {
      keywords: "tag category term merge combine duplicate preview impact overlap plan before",
      queries: [
        "What would happen if I merged these two tags together?",
        "Can you preview a term merge before actually doing it?",
        "How much overlap is there between these two categories if I merge them?",
        "Can this tool actually perform the merge, or just show me what would happen?",
        "What content would lose its duplicate tag assignment if I merge these terms?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "taxonomy_rename_term": {
    title: "Rename a tag or category",
    search: {
      keywords: "tag category term rename edit change name label fix typo",
      queries: [
        "Can you rename this tag?",
        "How do I fix a typo in a category name?",
        "Can you relabel a term without changing its parent or taxonomy?",
        "I want to rename an existing term in place.",
        "How do I change the display name of a category?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "taxonomy_unassign_terms": {
    title: "Remove tags from content",
    search: {
      keywords: "remove unassign detach take off tag category label term post page collection",
      queries: [
        "Take the Archived tag off this blog post.",
        "Remove this page’s Events category while keeping the category itself.",
        "Unassign these labels from the collection item.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
