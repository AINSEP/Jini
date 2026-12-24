import { expect, it } from 'vitest';
import { admitTelemetryAttributes } from '../telemetry-attributes.js';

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
