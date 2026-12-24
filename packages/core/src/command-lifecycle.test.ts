import { describe, expect, it } from 'vitest';
import { canonicalCommandInput, validateCommandPreview, type Preview } from './index.js';

function preview(overrides: Partial<Preview> = {}): Preview {
  return {
    actor: { scope: 'workspace', principal: 'user', run: 'run' },
    operation: 'invocation',
    tool: 'record.update',
    definitionVersion: 'first',
    action: 'apply',
    inputJson: '{"name":"new"}',
    targets: [{ kind: 'record', id: '2', version: 'v1' }],
    expiresAtMs: 100,
    ...overrides,
  };
}

describe('validateCommandPreview', () => {
  it('deeply snapshots targets, in kind and ID order, and the authenticated actor', () => {
    const actor = { scope: 'workspace', principal: 'user', run: 'run' };
    const target = { kind: 'entry', id: '2', version: 'v1' };
    const targets = [target, { kind: 'account', id: '3', version: 'v2' }, { kind: 'entry', id: '1', version: 'v3' }];
    const result = validateCommandPreview(preview({ actor, targets }));
    actor.run = 'other';
    target.version = 'v4';
    targets.pop();
    expect(result.actor.run).toBe('run');
    expect(result.targets).toEqual([
      { kind: 'account', id: '3', version: 'v2' },
      { kind: 'entry', id: '1', version: 'v3' },
      { kind: 'entry', id: '2', version: 'v1' },
    ]);
    expect([result, result.actor, result.targets, ...result.targets].every(Object.isFrozen)).toBe(true);
  });

  it('rejects empty, sparse, and duplicate target bindings', () => {
    for (const targets of [[], new Array(1), [
      { kind: 'record', id: '2', version: 'v1' },
      { kind: 'record', id: '2', version: 'v2' },
    ]]) {
      expect(() => validateCommandPreview(preview({ targets }))).toThrow('Invalid command preview.');
    }
  });

  it('accepts JCS UTF-16 key order, canonical numbers, and Unicode strings', () => {
    const inputJson = '{"10":0,"2":1e+30,"𝄞":["é",null],"":true}';
    expect(validateCommandPreview(preview({ inputJson })).inputJson).toBe(inputJson);
  });

  it.each([
    '{"name":"secret","name":"replacement"}',
    '{"name": "secret"}',
    '{"":true,"𝄞":false}',
    '{"v":1e400}',
    '{"v":"\\ud800"}',
    '{"\\ud800":0}',
    '{"v":-0}',
    'private invalid input',
  ])('refuses noncanonical or unrepresentable JSON without reporting it', inputJson => {
    expect(() => validateCommandPreview(preview({ inputJson }))).toThrow(/^Invalid command preview\.$/);
  });

  it('requires a representable expiry', () => {
    expect(() => validateCommandPreview(preview({ expiresAtMs: Infinity }))).toThrow('Invalid command preview.');
  });

  it('accepts only the receipt ID in an undo input', () => {
    const action = 'undo';
    const inputJson = '{"receiptId":"receipt"}';
    expect(validateCommandPreview(preview({ action, inputJson })).inputJson).toBe(inputJson);
    for (const invalid of ['{}', '{"receiptId":""}', '{"receiptId":1}', '{"inverse":{},"receiptId":"receipt"}']) {
      expect(() => validateCommandPreview(preview({ action, inputJson: invalid }))).toThrow('Invalid command preview.');
    }
  });
});


it('canonicalizes normalized values and refuses lossy JavaScript representations', () => {
  expect(canonicalCommandInput({ 2: 'two', 10: 'ten', z: [null, true] }))
    .toBe('{"10":"ten","2":"two","z":[null,true]}');
  for (const input of [{ value: undefined }, [NaN], Array(1), new Date(0)]) {
    expect(() => canonicalCommandInput(input)).toThrow('Invalid command preview.');
  }
});

it('snapshots only short, single-line Trash labels on undo', () => {
  const trashLabels = ['Draft', 'Notes'];
  const undo = preview({ action: 'undo', inputJson: '{"receiptId":"receipt"}', trashLabels });
  const snapshot = validateCommandPreview(undo);
  trashLabels.pop();
  expect(snapshot.trashLabels).toEqual(['Draft', 'Notes']);
  expect(Object.isFrozen(snapshot.trashLabels)).toBe(true);
  for (const label of [' ', 'two\nlines', 'x'.repeat(121)]) {
    expect(() => validateCommandPreview({ ...undo, trashLabels: [label] })).toThrow('Invalid command preview.');
  }
  expect(() => validateCommandPreview(preview({ trashLabels }))).toThrow('Invalid command preview.');
});
