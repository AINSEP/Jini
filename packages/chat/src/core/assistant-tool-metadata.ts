import type { ToolMetadataById } from '@jini-ai/core';
import { assistantHistoryToolMetadata } from './history-tool-metadata.js';
import type { ToolApprovalPolicy } from '@jini-ai/core/contracts/site/tool-metadata-approval-policy';

/** assistant registration declarations; shared placement rationale is in the host's tool-metadata aggregator. */
export const toolMetadata = {
  ...assistantHistoryToolMetadata,
  "tool_gaps_list": {
    search: { keywords: "audit tool gaps missing unavailable fallback capability assistant history review tools bash shell file direct edit write",
      queries: [
        'Show where the assistant was missing a tool.',
        'Review recent tasks that needed a fallback.',
        'Which tools did the assistant need but not have?',
      ] },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "assistant_admin_screen_link": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  // --- ask the administrator a question -----------------------------------------------------------------
  "assistant_ask_choice": {
    search: {
      keywords: "ask question choose choice options select single multiple checkbox radio form dialog input decision decide confirm confirmation choices option multi checklist approve approval permission go-ahead consent which one poll survey interactive get from user administrator before doing proceed",
      queries: [
        'Ask me which of these options to use.',
        'Show me a checklist so I can choose more than one answer.',
        'Let me choose between the two formats before you continue.',
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
    mcpUi: { redeemable: true },
  },
  "assistant_demo_a2ui": {
    title: 'Try an interactive display',
    search: {
      keywords: 'demo sample example interactive display chat preview test visual controls',
      queries: [
        'Show me an example of an interactive display in chat.',
        'Test whether this chat can show an interactive sample.',
        'Open the demonstration of chat display controls.',
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  // Pure form readback needs no confirmation token: submitting cannot mutate state.
  "assistant_demo_choices": {
    title: 'Try a choice form',
    search: {
      keywords: 'demo sample example choice form select checkbox radio test answers',
      queries: [
        'Show me a sample choice form.',
        'Test whether submitting a choice works in this chat.',
        'Open the demo with example answers I can select.',
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
    mcpUi: { redeemable: true },
  },
  "assistant_demo_image": {
    title: 'Show a sample image',
    search: {
      keywords: 'demo sample example image picture preview render display test chat',
      queries: [
        'Show an example image to test the display.',
        'Run the sample image preview in chat.',
        'Check that the assistant can receive a picture from a tool.',
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "assistant_render_ui": {
    search: {
      keywords: "render show display draw chart graph table dashboard visualize results inline chat put a here me build view embed in",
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
      keywords: "describe component properties props settings fields schema chart widget required options configuration interactive ui render rendering",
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
      keywords: "find search charts graphs widgets components visualizations controls tables picker display calendar component widget chart graph table button buttons checkbox card cards render rendering draw drawing visualize visualization interactive ui shadcn recharts pie bar line",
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
