import { readFileSync } from 'node:fs';
import type { AgentToolDefinition } from '@jini-ai/core';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { expectAuthoredExamples } from '../../../../../scripts/testing/authored-examples.mjs';
import { createEmailTemplatesAgentToolCatalog } from '../email-template-agent-tools.js';

const catalog = createEmailTemplatesAgentToolCatalog({ copy: { editHtmlPermission: 'host.edit_html' } });
const byName = new Map(catalog.map((tool) => [tool.name, tool]));

describe('createEmailTemplatesAgentToolCatalog', () => {
  it('publishes the five email-template tools with their side effects', () => {
    expect(catalog.map((tool) => [tool.name, tool.sideEffects])).toEqual([
      ['email_template_list', 'none'],
      ['email_template_get', 'none'],
      ['email_template_create', 'mutates-durable-state'],
      ['email_template_edit', 'mutates-durable-state'],
      ['email_template_preview', 'none'],
    ]);
  });

  it('authorizes reads with content.read and writes with the host edit-html permission it is bound with', () => {
    expect(catalog.map((tool) => [tool.name, tool.authorization.permission])).toEqual([
      ['email_template_list', 'content.read'],
      ['email_template_get', 'content.read'],
      ['email_template_create', 'host.edit_html'],
      ['email_template_edit', 'host.edit_html'],
      ['email_template_preview', 'content.read'],
    ]);
  });

  it('names the bound permission in the write tools’ model-facing text and nowhere else', () => {
    expect(byName.get('email_template_create')!.description.endsWith(' Requires host.edit_html.')).toBe(true);
    expect(byName.get('email_template_edit')!.description).toContain('expectedVersion is stale or another writer edited the template concurrently (EMAIL_TEMPLATES_VERSION_CONFLICT).');
    expect(byName.get('email_template_edit')!.description.endsWith(' Requires host.edit_html.')).toBe(true);
    expect(byName.get('email_template_list')!.description).toBe(
      "List this site's saved HTML email templates, ordered most recently updated first.\nUse when: Browsing available email templates, finding a template id before reading or editing it, or checking template subjects and declared fields.\nDon't use when: Reading a template's full HTML body — use email_template_get instead; rendering a template with sample or real values — use email_template_preview instead; creating or updating a template — use email_template_create or email_template_edit instead.\nArguments: limit (optional integer 1–100, default 25) caps page size; cursor (optional string) is the nextCursor token returned by an earlier email_template_list call.\nReturns: { templates: [{ id, name, subject, fields, version, updatedAt }], nextCursor? }. Pass id to email_template_get or email_template_preview, and pass nextCursor back as cursor for the next page.\nSide effects: None; read-only listing of saved templates.\nFails when: Caller lacks content.read permission (EMAIL_TEMPLATES_FORBIDDEN), input is not an object (ToolInputError), or limit or cursor is invalid (EMAIL_TEMPLATES_INVALID_INPUT).\nKeywords: email templates, list newsletters, transactional mail, \"Show me all my email templates\", \"What email templates do we have saved?\"",
    );
    for (const name of ['email_template_list', 'email_template_get', 'email_template_preview']) {
      expect(byName.get(name)!.description).not.toContain('host.edit_html');
    }
  });

  it('carries the field contract in get, create and edit, and the edit input contract', () => {
    for (const name of ['email_template_get', 'email_template_create', 'email_template_edit']) {
      expect(byName.get(name)!.description).toContain('A template is a full HTML email document. Its <title> is the subject (it may use fields).');
    }
    expect(byName.get('email_template_edit')!.inputSchema).toEqual({
      type: 'object',
      additionalProperties: false,
      required: ['id', 'html', 'expectedVersion'],
      properties: { id: { type: 'string' }, html: { type: 'string' }, expectedVersion: { type: 'integer', minimum: 1 } },
    });
  });
});

describe('createEmailTemplatesAgentToolCatalog pin', () => {
  const recorded = JSON.parse(readFileSync(new URL('./fixtures/email-template-catalog.json', import.meta.url), 'utf8')) as unknown;

  it('matches the catalog recorded from the unsplit implementation, schemas and descriptions included', () => {
    expect(JSON.parse(JSON.stringify(catalog))).toEqual(recorded);
  });

  it('keeps denial inputs intact: every read tool is content.read and every write tool is closed to extra input', () => {
    for (const name of ['email_template_create', 'email_template_edit']) {
      expect((byName.get(name)!.inputSchema as { additionalProperties: boolean }).additionalProperties).toBe(false);
    }
    expect(catalog.filter((tool) => tool.sideEffects === 'none').every((tool) => tool.authorization.permission === 'content.read')).toBe(true);
  });

  it('never emits a stored credential value in a description or schema', () => {
    expect(JSON.stringify(catalog)).not.toContain('sk-fixture-secret-0001');
    expect(JSON.stringify(catalog.map((tool) => tool.inputSchema))).not.toMatch(/"(password|secret|token|apiKey|accessToken)"/i);
  });
});

it('publishes schema-valid examples for create, get, and versioned edit', () => {
  expectAuthoredExamples(catalog, ['email_template_create', 'email_template_get', 'email_template_edit']);
});

it('exposes strict host definitions without undefined sibling properties on examples', () => {
  expectTypeOf(catalog).toEqualTypeOf<AgentToolDefinition[]>();
  // toStrictEqual, not toEqual: toEqual would accept an `undefined` sibling key, the defect pinned here.
  expect(byName.get('email_template_create')!.inputExample).toStrictEqual({
    name: 'New member welcome', subject: 'Welcome to the studio',
  });
  expect(byName.get('email_template_edit')!.inputExample).toStrictEqual({
    id: 'welcome-email', html: '<!doctype html><html><body><p>Welcome to the studio.</p></body></html>', expectedVersion: 3,
  });
});
