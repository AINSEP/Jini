import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "redirects_create": {
    title: "Create a URL redirect",
    search: {
      keywords: "url link redirect forward moved old new address vanity path 301 302 urls links point route short blog",
      queries: [
        "Can you set up a new redirect from the old URL to the new one?",
        "How do I create a redirect — will it stop me from making a loop?",
        "Can you add a redirect rule, or will it reject an unsafe target?",
        "I need a new URL forwarding rule.",
        "What happens if I try to create a duplicate redirect for the same source?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "redirects_get": {
    title: "Read a redirect rule",
    search: {
      keywords: "url link redirect read view details existing source destination status code rule one specific",
      queries: [
        "Can you show me the details of this one redirect rule?",
        "I have a redirect id, pull up its info.",
        "What does this specific redirect rule point to?",
        "Show me one redirect's source and target.",
        "Can you fetch a single redirect by id?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "redirects_get_hits": {
    title: "Check redirect traffic totals",
    search: {
      keywords: "url link redirect hits traffic clicks visits count statistics used how many people broken followed",
      queries: [
        "How many times has this redirect actually been used?",
        "When was the last time someone hit this redirect?",
        "I want to see traffic stats for a specific redirect.",
        "Has anyone even used this redirect rule?",
        "Can you show me the hit count for this redirect?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "redirects_import": {
    title: "Import multiple URL redirects",
    search: {
      keywords: "url redirect import bulk upload batch add many rules migrate old urls link links redirects csv all at once",
      queries: [
        "Add redirects for all of these old and new URL pairs.",
        "Import these forwarding rules in one batch after the site migration.",
        "Set up redirects for dozens of old product pages from this list.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "redirects_list": {
    title: "List site redirect rules",
    search: {
      keywords: "url link redirects forward list existing all active disabled rules inventory urls links redirect",
      queries: [
        "What redirects do we have set up on the site?",
        "Can you show me only the active redirect rules?",
        "Show redirects created by the import, without the rules we added manually.",
        "List all our URL redirect rules.",
        "What redirects are currently disabled?",
        "I need to see redirects filtered by source URL.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "redirects_tombstone": {
    title: "Trash a redirect rule",
    summary: "This moves the selected redirect rule to the Trash, where it can be restored.",
    search: {
      keywords: "url link redirect delete remove trash retire restore undo",
      queries: [
        "Can you delete this redirect rule?",
        "Move this redirect to the Trash.",
        "I want to remove a redirect we don't need anymore.",
        "What happens if I remove a redirect that's already in the Trash?",
        "Can you retire an old redirect rule but keep it restorable?",
      ],
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "redirects_update": {
    title: "Edit a URL redirect",
    search: {
      keywords: "url link redirect change edit update destination target status code",
      queries: [
        "Can you change where this redirect points to?",
        "I need to edit just the target URL on an existing redirect.",
        "How do I update a redirect rule's status?",
        "Can you fix a broken redirect without recreating it?",
        // Keep preservation vocabulary about redirect fields: generic "leave the rest alone"
        // makes URL routing compete with page-section edits in the full catalog's BM25 index.
        "Can I change a redirect's destination while keeping its source URL and status code unchanged?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
