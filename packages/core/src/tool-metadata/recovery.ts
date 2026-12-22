import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "backup_execute_restore": {
    title: 'Restore this site backup',
    summary: 'This replaces current site data with the selected backup.',
    search: {
      keywords: "restore rollback recover revert undo run execute confirm confirmed apply go back to an earlier version snapshot point actually do the",
      queries: [
        "Restore this site from its last backup.",
        "Put the site back to the backup I chose.",
      ],
    },
    approval: { class: 'restore-over-existing', confirmation: 'plan' },
  },
  "backup_get_capabilities": {
    search: {
      keywords: "backup availability cost snapshot restore support capability available",
      queries: [
        "Can this site take backups?",
        "Does creating a backup take extra resources?",
        "How expensive would restoring from backup be for this site?",
        "What mechanism does our backup system use?",
        "What's the cost class for restore points on this site?",
        "Can you tell me what kind of restore capability we have?",
        "Before I restore anything, what would it cost?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "backup_list_restore_points": {
    search: {
      keywords: "backup list snapshots snapshot backups checkpoint restore points history",
      queries: [
        "What backups do we have for this site?",
        "When was the last backup taken?",
        "What backup points do we have for this site?",
        "Can you list restore points newest first with what triggered them?",
        "How many restore points are there and what's their cost class?",
        "Show me all our site's snapshots.",
        "What restore points can I choose from?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "backup_plan_restore": {
    search: {
      keywords: "preview restore backup rollback revert recover undo snapshot",
      queries: [
        "If I restore this backup, what would I lose?",
        "Show me what would happen before restoring.",
        "If I restore to this point, what would actually change?",
        "Can you preview a restore before I commit to it?",
        "How much data would I lose if I restored to this backup point?",
        "What's the discarded-write window if I roll back to this restore point?",
        "Can you show me what a restore would do without actually doing it?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "recovery_get_status": {
    search: {
      keywords: "recovery warning status backup restore health check migration in progress banner problem",
      queries: [
        "Is anything blocking database recovery?",
        "Is a database update or restore already in progress?",
        "Is there anything wrong with our database recovery state right now?",
        "Is a migration currently stuck or interrupted?",
        "What's our current restore-point cost class?",
        "Is there an operation already in progress I should wait for?",
        "Are we missing a baseline watermark for recovery?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "recovery_resolve_deep_link": {
    search: {
      keywords: "verify backup link restore point check database timeline deep envelope",
      queries: [
        "Does this link point to a backup that still exists?",
        "Can you find the backup from this database history link?",
        "Is this restore-point link still valid, or was it faked?",
        "Can you double check this deep link actually points to a real restore point?",
        "Someone sent me a database timeline link, is it legit?",
        "How do I verify a restore point id from a link instead of trusting it blindly?",
        "Can you re-resolve this link server-side to make sure it's not stale?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
