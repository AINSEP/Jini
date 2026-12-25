import { expect, it } from 'vitest';
import { admitTelemetryAttributes, createTelemetryAttributeDiagnostic } from '../telemetry-attributes.js';

it('admits agent display names with spaces and still enforces the label boundary', () => {
  const dropped: string[] = [];
  const options = { alias: (id: string) => id, mask: (text: string) => text, onDrop: (name: string) => dropped.push(name) };
  expect(admitTelemetryAttributes({ 'gen_ai.agent.name': 'Local Agent', 'gen_ai.usage.input_tokens': 5 }, options))
    .toEqual({ 'gen_ai.agent.name': 'Local Agent', 'gen_ai.usage.input_tokens': 5 });
  for (const name of ['Agent\nName', 'Agent\u2028Name', 'Person@example.test', 'a'.repeat(129)]) {
    expect(admitTelemetryAttributes({ 'gen_ai.agent.name': name }, options)).toEqual({});
  }
  expect(admitTelemetryAttributes({ 'custom.name': 'Local Agent' }, options)).toEqual({});
  expect(dropped).toEqual([...Array.from({ length: 4 }, () => 'gen_ai.agent.name'), 'custom.name']);
});


it('keeps bounded route and database labels with a space without admitting free text', () => {
  const options = { alias: (id: string) => id, mask: (text: string) => text };
  expect(admitTelemetryAttributes({
    'http.route': 'GET /api/status', 'db.operation': 'select campaigns', 'custom.label': 'select campaigns',
  }, options)).toEqual({ 'http.route': 'GET /api/status', 'db.operation': 'select campaigns' });
  expect(admitTelemetryAttributes({
    'http.route': 'GET /api/status?key=value', 'db.operation': 'select campaigns where active', query: 'select campaigns',
  }, options)).toEqual({});
  expect(admitTelemetryAttributes({
    'http.route': 'GET /' + 'x'.repeat(124), 'db.operation': 'select campaigns\n',
  }, options)).toEqual({});
});

it('caps diagnostics for external attribute names without losing built-in names', () => {
  const reported: string[] = [];
  const runtime = {};
  const diagnose = createTelemetryAttributeDiagnostic(runtime, name => reported.push(name));
  for (let index = 0; index < 250; index++) diagnose(`prompt_${index}`);
  const otherPort = createTelemetryAttributeDiagnostic(runtime, name => reported.push(name));
  otherPort('prompt_0');
  otherPort('unsent_body');
  otherPort('gen_ai.agent.name');
  diagnose('gen_ai.agent.name');
  for (const name of ['guard.sample_count', 'route.from', 'tool.execution_id']) {
    diagnose(name);
    otherPort(name);
  }
  expect(reported).toEqual([
    ...Array.from({ length: 200 }, (_, index) => `prompt_${index}`),
    '[more attribute names dropped]',
    'gen_ai.agent.name',
    'guard.sample_count', 'route.from', 'tool.execution_id',
  ]);
});
