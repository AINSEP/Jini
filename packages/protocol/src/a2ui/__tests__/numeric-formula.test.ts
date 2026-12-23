import { describe, expect, it } from 'vitest';
import { createA2uiInterpreter, createLabCatalog, snapshotSurface, writeNumericBinding, resolveDynamicValue } from '../index.js';

const expression = { op: 'divide', left: { op: 'add', left: { input: 'lodging' }, right: { input: 'transport' } }, right: { input: 'people' } };
const formula = { call: 'jini.numericFormula', args: { expression, lodging: { path: '/lodging' }, transport: { path: '/transport' }, people: { path: '/people' } } };
function fixture() {
  const catalog = createLabCatalog({});
  const interpreter = createA2uiInterpreter({ catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'id' } });
  const raw = { version: 'v1.0', createSurface: { surfaceId: 'trip', catalogId: catalog.catalogId, sendDataModel: true,
    surfaceProperties: { documentArtifact: { name: 'budget.chart.json', documentId: 'budget' } },
    dataModel: { lodging: 180, transport: 120, people: 3 }, components: [{ id: 'root', component: 'Text', text: formula }] } };
  return { interpreter, raw };
}

describe('local numeric formula bindings', () => {
  it('recalculates a trip share and restores edits and document links after JSON persistence', () => {
    const { interpreter, raw } = fixture();
    expect(interpreter.applyAgentMessage({ raw }).rendererMessages).toEqual([]);
    expect(interpreter.resolve({ surfaceId: 'trip', value: formula })).toEqual({ ok: true, value: 100 });
    expect(writeNumericBinding({ interpreter, surfaceId: 'trip', binding: { path: '/lodging' }, value: '240' })).toEqual({ ok: true });
    expect(interpreter.resolve({ surfaceId: 'trip', value: formula })).toEqual({ ok: true, value: 120 });
    const saved = JSON.parse(JSON.stringify(snapshotSurface({ interpreter, surfaceId: 'trip' })));
    const restored = fixture().interpreter;
    expect(restored.applyAgentMessage({ raw: saved }).rendererMessages).toEqual([]);
    expect(restored.resolve({ surfaceId: 'trip', value: formula })).toEqual({ ok: true, value: 120 });
    expect(saved.createSurface.surfaceProperties).toEqual(raw.createSurface.surfaceProperties);
    expect(saved.createSurface.sendDataModel).toBe(true);
  });

  it.each(['', ' ', 'abc', 'Infinity', '1e999'])('refuses invalid numeric input %j without overwriting valid data', value => {
    const { interpreter, raw } = fixture();
    interpreter.applyAgentMessage({ raw });
    expect(writeNumericBinding({ interpreter, surfaceId: 'trip', binding: { path: '/lodging' }, value }).ok).toBe(false);
    expect(interpreter.resolve({ surfaceId: 'trip', value: formula })).toEqual({ ok: true, value: 100 });
  });

  it.each([0, '3', null, Infinity])('reports invalid or zero denominators %j instead of stale output', people => {
    const { interpreter, raw } = fixture();
    interpreter.applyAgentMessage({ raw });
    interpreter.applyAgentMessage({ raw: { version: 'v1.0', updateDataModel: { surfaceId: 'trip', path: '/people', value: people } } });
    expect(interpreter.resolve({ surfaceId: 'trip', value: formula })).toMatchObject({ ok: false, reason: 'FUNCTION_THREW' });
  });

  it.each([{ input: '__proto__' }, { op: 'eval', left: 1, right: 2 }, { input: 'missing' }, { op: 'multiply', left: 1e308, right: 1e308 }])('rejects unsafe expressions %j', invalid => {
    const { interpreter, raw } = fixture();
    interpreter.applyAgentMessage({ raw });
    expect(interpreter.resolve({ surfaceId: 'trip', value: { call: 'jini.numericFormula', args: { expression: invalid } } })).toMatchObject({ ok: false, reason: 'FUNCTION_THREW' });
  });

  it('bounds nested expressions and refuses formula execution on the agent side', () => {
    const { interpreter, raw } = fixture();
    interpreter.applyAgentMessage({ raw });
    expect(resolveDynamicValue({ value: formula, ctx: { dataModel: raw.createSurface.dataModel, catalog: createLabCatalog({}), side: 'agent' } }))
      .toMatchObject({ ok: false, reason: 'FUNCTION_NOT_CALLABLE_FROM_SIDE' });
    let nested: unknown = 1;
    for (let i = 0; i < 40; i++) nested = { op: 'add', left: nested, right: 1 };
    expect(interpreter.resolve({ surfaceId: 'trip', value: { call: 'jini.numericFormula', args: { expression: nested as never } } })).toMatchObject({ ok: false, reason: 'FUNCTION_THREW' });
  });

  it('refuses writes through undeclared, relative or prototype paths', () => {
    const { interpreter, raw } = fixture();
    interpreter.applyAgentMessage({ raw });
    for (const path of ['/missing', 'lodging', '/__proto__/polluted']) {
      expect(writeNumericBinding({ interpreter, surfaceId: 'trip', binding: { path }, value: '9' }).ok).toBe(false);
    }
    expect(snapshotSurface({ interpreter, surfaceId: 'missing' })).toBeUndefined();
  });
});

it('takes detached snapshots so later host mutations cannot change a pending save', () => {
  const { interpreter, raw } = fixture();
  interpreter.applyAgentMessage({ raw });
  const saved = snapshotSurface({ interpreter, surfaceId: 'trip' });
  raw.createSurface.surfaceProperties.documentArtifact.name = 'changed.json';
  expect(saved?.createSurface.surfaceProperties).toEqual({ documentArtifact: { name: 'budget.chart.json', documentId: 'budget' } });
});

it('supports subtraction, multiplication, decimal and negative constants without executing code', () => {
  const { interpreter, raw } = fixture();
  interpreter.applyAgentMessage({ raw });
  expect(interpreter.resolve({ surfaceId: 'trip', value: { call: 'jini.numericFormula', args: {
    expression: { op: 'multiply', left: { op: 'subtract', left: 2.5, right: 3 }, right: -4 },
  } } })).toEqual({ ok: true, value: 2 });
});

it('rounds and formats the result of a power expression in a live form', () => {
  const { interpreter, raw } = fixture();
  interpreter.applyAgentMessage({ raw });
  const value = { call: 'jini.formatCurrency', args: {
    value: { call: 'jini.numericFormula', args: {
      expression: { op: 'round', left: { op: 'power', left: { input: 'rate' }, right: 12 }, right: 2 },
      rate: 1.01,
    } },
    currency: 'EUR', locale: 'de-DE',
  } };
  expect(interpreter.resolve({ surfaceId: 'trip', value })).toEqual({ ok: true, value: '1,13\u00a0€' });
});
