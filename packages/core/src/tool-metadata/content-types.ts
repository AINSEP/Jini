import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "collections_content_type_define": {
    title: "Define a collection type",
    search: {
      keywords: "content type custom collection fields schema model define register new products events structure post kind of build team staff bio",
      queries: [
        "How do I add a brand new content type to the CMS?",
        "We need a new kind of entry for 'Events' — how do I register that?",
        "Can you set up a new content model with its own fields?",
        "I want to create a custom content type from scratch.",
        "How do I register a new entry schema in the workspace?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "collections_content_type_deprecate": {
    title: "Retire a collection type",
    search: {
      keywords: "collection content type retire deprecate freeze block new entries stop creating keep existing using disable old outdated no longer need",
      queries: [
        "How do I stop people from creating new entries of a certain type?",
        "We don't want any more 'Legacy Post' entries made, can you retire that type?",
        "Can you mark this content type as deprecated?",
        "I want to phase out an old content type without deleting existing entries.",
        "How do I block new entries for a content type but keep the old ones?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "collections_content_type_list": {
    title: "List collection type definitions",
    search: {
      keywords: "collection content types schema models list available fields structure active version definitions what kinds exist collections have",
      queries: [
        "What content types do we have set up on the site?",
        "Where can I see all my content type schemas and their current version?",
        "Is the 'Recipe' content type still active or did someone retire it?",
        "I need the current version number for a content type before I edit it.",
        "Can you show me every content type, including old ones nobody uses anymore?",
        "Which collections / content types do I have?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "collections_content_type_reactivate": {
    title: "Reopen a retired collection type",
    search: {
      keywords: "content type collection reactivate restore undeprecate enable resume reopen active entries bring back again turn on",
      queries: [
        "I deprecated a content type by mistake, can you turn it back on?",
        "How do I bring back a retired content type?",
        "Can you make a deprecated content type active again?",
        "We need to start using that old content type again.",
        "How do I undo a content type deprecation?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "collections_content_type_tombstone": {
    title: "Permanently close a collection type",
    summary: "This permanently closes the retired collection type and removes its field indexes, and it cannot be reopened.",
    search: {
      keywords: "content type permanently remove close tombstone shut down indexes irreversible retired collection delete destroy get rid of",
      queries: [
        "How do I permanently get rid of a deprecated content type?",
        "Permanently close this retired type and tear down its field indexes.",
        "We're done with this content type forever, how do I tear it down?",
        "How do I clean up the search indexes for an old content type?",
        "Is there a way to finalize deleting a content type that's already deprecated?",
        "Can you fully remove a content type and its indexes?",
      ],
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "collections_content_type_update_fields": {
    title: "Change a collection’s fields",
    search: {
      keywords: "content type collection fields schema add remove edit structure update model columns properties change rename field new column property products price",
      queries: [
        "I need to change the fields on an existing content type.",
        "How do I add a new field to the 'Product' content type?",
        "Can you replace the whole schema for this content type?",
        "The fields on our content type are wrong, how do I fix them?",
        "I want to overwrite the field list for a content type.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Token-gated cleanup is excluded from the assistant catalog.
  "collections_plan_cleanup": {
    search: {
      keywords: "content type content types cleanup clean up purge wipe delete permanently preview plan check what would happen before dry run eligible eligibility tombstoned old unused",
    },
  },
  "collections_execute_cleanup": {
    search: {
      keywords: "content type content types cleanup clean up purge wipe delete permanently erase get rid of remove run execute confirm confirmed tombstoned old unused rows records data",
    },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
