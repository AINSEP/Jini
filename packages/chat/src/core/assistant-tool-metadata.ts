import type { ToolMetadataById } from '@jini-ai/core';
import { assistantHistoryToolMetadata } from './history-tool-metadata.js';
import type { ToolApprovalPolicy } from '@jini-ai/core/contracts/site/tool-metadata-approval-policy';

/** assistant registration declarations; shared placement rationale is in the host's tool-metadata aggregator. */
export const toolMetadata = {
  ...assistantHistoryToolMetadata,
  "tool_gaps_list": {
    search: { keywords: "tool gaps fallback Bash shell direct file edit write missing tools audit" },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "assistant_admin_screen_link": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  // --- ask the administrator a question -----------------------------------------------------------------
  "assistant_ask_choice": {
    search: {
      keywords: "ask question decide decision confirm confirmation choose choice choices options option select " +
        "single multi checklist checkbox radio approve approval permission go-ahead consent which one " +
        "poll survey form dialog interactive get input from user administrator before doing proceed",
    },
    approval: { class: 'read', confirmation: 'direct' },
    mcpUi: { redeemable: true },
  },
  "assistant_demo_a2ui": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  // Pure form readback needs no confirmation token: submitting cannot mutate state.
  "assistant_demo_choices": {
    approval: { class: 'read', confirmation: 'direct' },
    mcpUi: { redeemable: true },
  },
  "assistant_demo_image": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  "assistant_render_ui": {
    search: {
      keywords: 'render show display draw chart graph table dashboard visualize results inline chat',
      queries: [
        'Show me a chart of these results right here in the chat.',
        'Draw a table so I can compare these numbers.',
        'Put a dashboard with these figures in the conversation.',
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "describe_component": {
    search: {
      keywords: 'describe component properties props settings fields schema chart widget required options configuration',
      queries: [
        'What fields does this chart component need?',
        'Show the accepted settings for the table widget I picked.',
        'Look up the property rules for this specific control id.',
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  // --- interactive-UI component catalog -----------------------------------------------------------------
  "search_components": {
    search: {
      keywords: 'find search charts graphs widgets components visualizations controls tables picker display calendar',
      queries: [
        'Find a chart component that can show a time series.',
        'Is there an interactive table widget where I can click a row?',
        'Look up a control that lets the user pick a date.',
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "assistant_tool_failure_recovery": {
    mcpUi: { redeemable: true },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
