import assert from 'node:assert/strict';
import test from 'node:test';
import { BuildRefusal, submitExpoBuild } from '../skills/expo-build/build.mjs';

const fail = error => async () => { throw error; };
const local = async () => 'local';

test('submit first even with a Mac', async () => {
  assert.equal(await submitExpoBuild({ platform: 'darwin', submit: async () => 'queued', local }), 'queued');
});

for (const kind of ['rate-limit', 'quota', 'queue-limit']) {
  test('retry a typed ' + kind + ' refusal only on a Mac', async () => {
    const original = new Error(kind);
    const submit = fail(new BuildRefusal(kind, original));
    assert.equal(await submitExpoBuild({ platform: 'darwin', submit, local }), 'local');
    await assert.rejects(submitExpoBuild({ platform: 'linux', submit, local }), e => e === original);
    const failed = new Error('signing');
    await assert.rejects(submitExpoBuild({ platform: 'darwin', submit, local: fail(failed) }), e => e === failed);
  });
}

test('preserve original failures, including lookalikes', async () => {
  for (const error of [new Error('quota'), { kind: 'queue-limit' }, { status: 429 }, new Error('signing')]) {
    await assert.rejects(submitExpoBuild({ platform: 'darwin', submit: fail(error), local }), e => e === error);
  }
});
