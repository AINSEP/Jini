import { describe, expect, it } from 'vitest';
import * as mcpUi from '../index.js';
import * as surfaces from '../surfaces/index.js';
import { defineSecretCardTool } from '../secret-card.js';

describe('@jini-ai/ui/mcp-ui/surfaces barrel', () => {
  it('exports the same secret-card owner as the dedicated universal entry', () => {
    expect(mcpUi.defineSecretCardTool).toBe(defineSecretCardTool);
  });
  it('exports the srcdoc isolation sandbox', () => {
    expect(mcpUi.MCP_UI_VIEW_SANDBOX).toBe('allow-scripts');
  });
  it('exports confirmation-token and early-message stores', () => {
    expect(mcpUi.createConfirmationStore).toBeTypeOf('function');
    expect(mcpUi.createEarlyMessageBuffer).toBeTypeOf('function');
  });
  it('exports the protocol version', () => {
    expect(mcpUi.MCP_UI_PROTOCOL_VERSION).toBe('2026-01-26');
  });

  it('exports script escaping (resource readers live in @jini-ai/protocol/mcp-ui)', () => {
    expect(mcpUi.escapeJsValue).toBeTypeOf('function');
  });

  it('re-exports every surface builder', () => {
    for (const name of ['renderSurfaceDocument', 'renderBridgeScript', 'renderTokenBlock', 'renderFieldControl'] as const) {
      expect(surfaces[name]).toBeTypeOf('function');
      expect(mcpUi[name]).toBe(surfaces[name]);
    }
    expect(mcpUi.buildConfirmationSurface).toBe(surfaces.buildConfirmationSurface);
    expect(mcpUi.buildFormSurface).toBe(surfaces.buildFormSurface);
    expect(mcpUi.renderCheckbox).toBe(surfaces.renderCheckbox);
    expect(mcpUi.renderSelect).toBe(surfaces.renderSelect);
    expect(mcpUi.renderTextInput).toBe(surfaces.renderTextInput);
  });
});
