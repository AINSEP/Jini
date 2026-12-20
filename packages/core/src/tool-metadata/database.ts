import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  // --- backup / recovery -------------------------------------------------------------------
  "backup_create_restore_point": {
    search: {
      keywords: "backup save checkpoint",
      queries: [
        "Can you create a backup now?",
        "Save a recovery point before I make these changes.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "database_execute_migrate_forward": {
    title: 'Apply database changes',
    summary: 'This applies the planned database changes and may permanently change stored data.',
    search: {
      keywords: "database update apply",
      queries: [
        "Go ahead with the database update.",
        "Can you start the database upgrade?",
      ],
    },
    approval: { class: 'delete', confirmation: 'plan' },
  },
  "database_get_health": {
    search: {
      keywords: "database health connectivity",
      queries: [
        "Is the database responding?",
        "Can you check if the database can read its update history?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "database_get_schema_state": {
    search: {
      keywords: "database structure versions",
      queries: [
        "Is our database structure out of sync?",
        "Can you compare the current database version with the saved version?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "database_list_pending_migrations": {
    search: {
      keywords: "database pending updates",
      queries: [
        "Which database updates haven't been applied?",
        "Are there any database updates waiting?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "database_list_restore_points": {
    search: {
      keywords: "backup history checkpoints",
      queries: [
        "Which database backups are available?",
        "When was the last database backup taken?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "database_plan_migrate_forward": {
    search: {
      keywords: "preview database update",
      queries: [
        "Can you preview the database update?",
        "Can the site take a backup before the upgrade?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "database_query_timeline": {
    search: {
      keywords: "database history activity",
      queries: [
        "What's the history of database updates and restores?",
        "What happened most recently to the database?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "database_get_restore_guidance": {
    search: {
      keywords: "database restore recover rollback revert snapshot earlier version how do i where do i go recovery guidance link help",
    },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
