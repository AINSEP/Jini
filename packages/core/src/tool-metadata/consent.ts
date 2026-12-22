/** @file Consent tool discovery and confirmation policy; projected by the native registry. */
import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';
export const toolMetadata = {
  consent_get_settings: { search: { keywords: "cookie settings banner consent current draft published privacy", queries: ['Read the cookie banner settings.', 'What cookie policy is live right now?'] }, approval: { class: 'read', confirmation: 'direct' } },
  consent_get_readiness: { search: { keywords: "cookies readiness banner cookie consent preview dry run trackers scripts categories placement", queries: ['Is my cookie banner ready to turn on?', 'Can you check my homepage before I turn on the cookie banner?'] }, approval: { class: 'read', confirmation: 'direct' } },
  consent_explain_blocked: { search: { keywords: "blocked scripts trackers cookie consent iframe fonts why paused", queries: ['Why are my scripts blocked before consent?', 'Why do some things only load after I accept cookies?'] }, approval: { class: 'read', confirmation: 'direct' } },
  consent_update_settings: {
    title: 'Change consent settings',
    summary: 'This changes how this site requests and records visitor consent.',
    search: { keywords: "edit banner draft change cookie consent text appearance position css rules", queries: ['Change my cookie banner settings.', 'Save this new cookie banner wording as a draft.'] }, approval: { class: 'escalation', confirmation: 'plan' } },
  consent_publish_settings: {
    title: 'Publish consent settings',
    summary: 'This makes the consent settings available to visitors.',
    search: { keywords: "publish banner policy enable disable cookie consent draft privacy", queries: ['Publish the reviewed cookie consent draft.', 'Make the new cookie banner settings live.'] }, approval: { class: 'publish', confirmation: 'plan' } },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
