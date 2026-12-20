import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "backup_execute_restore": {
    title: 'Restore this site backup',
    summary: 'This replaces current site data with the selected backup.',
    search: {
      keywords: "restore rollback recover",
      queries: [
        "Restore this site from its last backup.",
        "Put the site back to the backup I chose.",
      ],
    },
    approval: { class: 'restore-over-existing', confirmation: 'plan' },
  },
  "backup_get_capabilities": {
    search: {
      keywords: "backup availability cost",
      queries: [
        "Can this site take backups?",
        "Does creating a backup take extra resources?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "backup_list_restore_points": {
    search: {
      keywords: "backup list snapshots",
      queries: [
        "What backups do we have for this site?",
        "When was the last backup taken?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "backup_plan_restore": {
    search: {
      keywords: "preview restore backup",
      queries: [
        "If I restore this backup, what would I lose?",
        "Show me what would happen before restoring.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "recovery_get_status": {
    search: {
      keywords: "recovery warning status",
      queries: [
        "Is anything blocking database recovery?",
        "Is a database update or restore already in progress?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "recovery_resolve_deep_link": {
    search: {
      keywords: "verify backup link",
      queries: [
        "Does this link point to a backup that still exists?",
        "Can you find the backup from this database history link?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
