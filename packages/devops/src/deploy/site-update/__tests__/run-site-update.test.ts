import { describe, expect, it, vi } from 'vitest';
import type { SiteUpdateApproval, SiteUpdatePlan, SiteUpdateReadinessOptions } from '../contracts.js';
import { createFakeSiteUpdate, type FakeSiteUpdateOptions } from '../fake-site-update.js';
import { finishPreparedSiteUpdate, prepareSiteUpdate, runSiteUpdate, type PreparedSiteUpdate } from '../run-site-update.js';

const plan: SiteUpdatePlan = { fromVersion: '0.7.3-next.2', toVersion: '0.7.3', notes: 'Faster pages.' };
const approval: SiteUpdateApproval = { kind: 'owner-approval', approvedBy: 'owner-1', toVersion: '0.7.3' };

function setup(options: FakeSiteUpdateOptions = {}) {
  return createFakeSiteUpdate({ runningVersion: '0.7.3-next.2', latest: { version: '0.7.3', notes: 'Faster pages.' } }, options);
}

describe('runSiteUpdate — never auto-update', () => {
  it('refuses without an approval and calls no port at all', async () => {
    const fake = setup();
    const check = vi.fn(async () => ({ status: 'passed' as const }));
    const ports = { ...fake.ports, preflight: { check } };
    const result = await runSiteUpdate({ ports, plan, approval: undefined });
    expect(check).not.toHaveBeenCalled();
    expect(result.outcome).toBe('refused');
    expect(result.steps).toEqual([{ step: 'approval', status: 'refused', detail: 'The owner has not approved this update, so nothing was changed.' }]);
    expect(fake.calls).toEqual([]);
    expect(fake.state.liveVersion).toBe('0.7.3-next.2');
  });

  it('refuses an approval given for a different version', async () => {
    const fake = setup();
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval: { ...approval, toVersion: '0.8.0' } });
    expect(result.outcome).toBe('refused');
    expect(fake.calls).toEqual([]);
  });

  it('refuses an approval with no approver named', async () => {
    const fake = setup();
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval: { ...approval, approvedBy: ' ' } });
    expect(result.outcome).toBe('refused');
    expect(fake.calls).toEqual([]);
  });

  it('refuses a plan that is not an upgrade, without calling any port', async () => {
    const fake = setup();
    const downgrade = { fromVersion: '0.7.3', toVersion: '0.7.3-next.2', notes: '' };
    const result = await runSiteUpdate({ ports: fake.ports, plan: downgrade, approval: { ...approval, toVersion: '0.7.3-next.2' } });
    expect(result.outcome).toBe('refused');
    expect(result.steps[0]).toEqual({ step: 'approval', status: 'refused', detail: '0.7.3-next.2 is not newer than the running 0.7.3, so nothing was changed.' });
    expect(fake.calls).toEqual([]);
  });

  it('refuses a plan with an invalid version and reports the ERR- id', async () => {
    const fake = setup();
    const result = await runSiteUpdate({ ports: fake.ports, plan: { ...plan, toVersion: 'newest' }, approval: { ...approval, toVersion: 'newest' } });
    expect(result.outcome).toBe('refused');
    expect(result.errorId).toBe('ERR-FAKE-0000-0000-0001');
    expect(result.steps[0]?.detail).toBe('ERR-FAKE-0000-0000-0001: "newest" is not a version number like 1.2.3.');
    expect(fake.calls).toEqual([]);
  });
});

describe('runSiteUpdate — safety order', () => {
  it('happy path runs backup, readiness, apply, verify in that order and reports what changed', async () => {
    const fake = setup();
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(fake.calls).toEqual(['createBackup', 'check:0.7.3', 'applyUpdate:0.7.3:backup-1', 'verifyUpdate:0.7.3']);
    expect(result.outcome).toBe('updated');
    expect(result.steps.map((s) => `${s.step}:${s.status}`)).toEqual(['approval:done', 'backup:done', 'readiness:done', 'apply:done', 'verify:done']);
    expect(result.backupId).toBe('backup-1');
    expect(result.changes).toEqual({ fromVersion: '0.7.3-next.2', toVersion: '0.7.3', notes: 'Faster pages.' });
    expect(result.summary).toBe('Updated from 0.7.3-next.2 to 0.7.3. What changed: Faster pages.');
    expect(fake.state.liveVersion).toBe('0.7.3');
  });

  it('a blocked readiness gate stops before any deploy and reports why with recovery copy', async () => {
    const fake = setup({ readiness: { status: 'blocked', reason: 'The visits table still needs its new column.' } });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(fake.calls).toEqual(['createBackup', 'check:0.7.3']);
    expect(result.outcome).toBe('blocked');
    expect(result.steps.at(-1)).toEqual({ step: 'readiness', status: 'blocked', detail: 'ERR-FAKE-0000-0000-0001: The database is not ready for this update. The visits table still needs its new column. Check migration readiness before trying again.' });
    expect(result.summary).toBe(result.steps.at(-1)?.detail);
    expect(fake.state.liveVersion).toBe('0.7.3-next.2');
  });

  it('a failed verify rolls back to the kept previous version', async () => {
    const fake = setup({ verify: { status: 'unhealthy', reason: 'The home page answered 500.' } });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(fake.calls).toEqual(['createBackup', 'check:0.7.3', 'applyUpdate:0.7.3:backup-1', 'verifyUpdate:0.7.3', 'rollback:0.7.3-next.2:backup-1']);
    expect(result.outcome).toBe('rolled-back');
    expect(result.summary).toBe('ERR-FAKE-0000-0000-0001: The new version did not pass its live check. The home page answered 500. The site was rolled back to 0.7.3-next.2.');
    expect(fake.state.liveVersion).toBe('0.7.3-next.2');
  });

  it('a verify that throws is treated as unhealthy and rolls back', async () => {
    const fake = setup({ failOn: 'verifyUpdate' });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(result.outcome).toBe('rolled-back');
    expect(result.summary).toBe('ERR-FAKE-0000-0000-0001: The new version did not pass its live check, so the site was rolled back to 0.7.3-next.2.');
    expect(JSON.stringify(result)).not.toContain('fake verifyUpdate failed');
    expect(fake.calls.at(-1)).toBe('rollback:0.7.3-next.2:backup-1');
  });

  it('a failed apply rolls back, because the deploy may have half-landed', async () => {
    const fake = setup({ failOn: 'applyUpdate' });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(result.outcome).toBe('rolled-back');
    expect(result.errorId).toBe('ERR-FAKE-0000-0000-0001');
    expect(fake.calls).toEqual(['createBackup', 'check:0.7.3', 'applyUpdate:0.7.3:backup-1', 'rollback:0.7.3-next.2:backup-1']);
  });

  it('a failed rollback is reported loudly with the backup id to restore from', async () => {
    const fake = setup({ verify: { status: 'unhealthy', reason: 'Blank page.' }, failOn: 'rollback' });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(result.outcome).toBe('rollback-failed');
    expect(result.summary).toBe('ERR-FAKE-0000-0000-0001: The new version failed its live check. Blank page. Going back to 0.7.3-next.2 also failed. Restore backup backup-1 by hand.');
    expect(result.steps.at(-1)).toMatchObject({ step: 'rollback', status: 'failed' });
  });

  it('a failed backup stops everything before the readiness gate', async () => {
    const fake = setup({ failOn: 'createBackup' });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(result.outcome).toBe('failed');
    expect(result.summary).toBe('ERR-FAKE-0000-0000-0001: The backup could not be made, so nothing was changed.');
    expect(fake.calls).toEqual(['createBackup']);
  });

  it('a readiness check that throws stops before any deploy', async () => {
    const fake = setup({ failOn: 'check' });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(result.outcome).toBe('failed');
    expect(fake.calls).toEqual(['createBackup', 'check:0.7.3']);
  });
});

describe('runSiteUpdate — edge reporting', () => {
  it('says only the versions when the release has no notes', async () => {
    const fake = setup();
    const result = await runSiteUpdate({ ports: fake.ports, plan: { ...plan, notes: '  ' }, approval });
    expect(result.summary).toBe('Updated from 0.7.3-next.2 to 0.7.3.');
  });

  it('records a non-Error backup rejection and keeps that value out of the saved result', async () => {
    const fake = setup();
    fake.ports.backup.createBackup = async () => { throw 'disk full'; };
    const seen: unknown[] = [];
    const result = await runSiteUpdate({ ports: {
      ...fake.ports, reporter: { record: (entry, options) => { seen.push({ entry, options }); return { errorId: options!.errorId! }; } },
    }, plan, approval });
    expect(result.summary).toBe('ERR-FAKE-0000-0000-0001: The backup could not be made, so nothing was changed.');
    expect(seen).toEqual([{
      entry: { error: 'disk full', step: 'Back up site', operation: 'site.update' },
      options: { errorId: result.errorId },
    }]);
    expect(JSON.stringify(result)).not.toContain('disk full');
  });

  it('lets a failing error-id port surface instead of reporting a failure with no id', async () => {
    const fake = setup();
    fake.ports.ids = { newId: () => { throw new Error('id source down'); } };
    await expect(runSiteUpdate({ ports: fake.ports, plan: { ...plan, toVersion: 'bad' }, approval: { ...approval, toVersion: 'bad' } })).rejects.toThrow('id source down');
    expect(fake.calls).toEqual([]);
  });
});

describe('runSiteUpdate — abort', () => {
  it('an abort before the backup calls nothing', async () => {
    const fake = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval }, { signal: controller.signal });
    expect(result.outcome).toBe('aborted');
    expect(fake.calls).toEqual([]);
  });

  it('an abort after the readiness gate stops before apply', async () => {
    const controller = new AbortController();
    const fake = setup({ onCall: (name) => { if (name.startsWith('check:')) controller.abort(); } });
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval }, { signal: controller.signal });
    expect(result.outcome).toBe('aborted');
    expect(fake.calls).toEqual(['createBackup', 'check:0.7.3']);
    expect(result.steps.at(-1)).toEqual({ step: 'apply', status: 'skipped', detail: 'Stopped before deploying because the update was cancelled. The site was not changed.' });
    expect(fake.state.liveVersion).toBe('0.7.3-next.2');
  });

  it('passes the abort signal through to every port call', async () => {
    const controller = new AbortController();
    const fake = setup();
    await runSiteUpdate({ ports: fake.ports, plan, approval }, { signal: controller.signal });
    expect(fake.signals.every((signal) => signal === controller.signal)).toBe(true);
    expect(fake.signals).toHaveLength(4);
  });
});

/** Wraps the fake's rollback so it behaves like a real port: a cancelled signal makes it refuse to run. */
function withCancellationAwareRollback(fake: ReturnType<typeof setup>): void {
  const rollback = fake.ports.site.rollback;
  fake.ports.site.rollback = async (input, optional) => {
    if (optional?.signal?.aborted) throw new Error('rollback cancelled');
    await rollback(input, optional);
  };
}

describe('runSiteUpdate — rollback outlives the caller cancellation', () => {
  it('a failed apply still rolls back when the caller cancelled during the deploy', async () => {
    const controller = new AbortController();
    const fake = setup({ failOn: 'applyUpdate', onCall: (name) => { if (name.startsWith('applyUpdate:')) controller.abort(); } });
    withCancellationAwareRollback(fake);
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval }, { signal: controller.signal });
    expect(result.outcome).toBe('rolled-back');
    expect(fake.state.liveVersion).toBe('0.7.3-next.2');
    expect(fake.signals.at(-1)).not.toBe(controller.signal);
  });

  it('a failed live check still rolls back when the caller cancelled during the check', async () => {
    const controller = new AbortController();
    const fake = setup({ verify: { status: 'unhealthy', reason: 'Blank page.' }, onCall: (name) => { if (name.startsWith('verifyUpdate:')) controller.abort(); } });
    withCancellationAwareRollback(fake);
    const result = await runSiteUpdate({ ports: fake.ports, plan, approval }, { signal: controller.signal });
    expect(result.outcome).toBe('rolled-back');
    expect(result.steps.at(-1)).toEqual({ step: 'rollback', status: 'done', detail: 'Back on 0.7.3-next.2.' });
  });

  it('bounds the rollback with the host-given rollback signal instead of the run signal', async () => {
    const run = new AbortController();
    const rollbackLifetime = new AbortController();
    const fake = setup({ failOn: 'applyUpdate' });
    await runSiteUpdate({ ports: fake.ports, plan, approval }, { signal: run.signal, rollbackSignal: rollbackLifetime.signal });
    expect(fake.calls.at(-1)).toBe('rollback:0.7.3-next.2:backup-1');
    expect(fake.signals.at(-1)).toBe(rollbackLifetime.signal);
  });
});

describe('createFakeSiteUpdate', () => {
  it('checkForUpdate and planUpdate produce a plan from the release feed', async () => {
    const fake = setup();
    const available = await fake.ports.site.checkForUpdate({ runningVersion: '0.7.3-next.2' });
    expect(available).toEqual({ latest: '0.7.3', notes: 'Faster pages.' });
    expect(await fake.ports.site.planUpdate({ runningVersion: '0.7.3-next.2', update: available! })).toEqual(plan);
    expect(await fake.feed.latestRelease({})).toEqual({ version: '0.7.3', notes: 'Faster pages.' });
  });

  it('checkForUpdate is null once the site runs the latest release', async () => {
    const fake = setup();
    await runSiteUpdate({ ports: fake.ports, plan, approval });
    expect(await fake.ports.site.checkForUpdate({ runningVersion: fake.state.liveVersion })).toBeNull();
  });
});

/** Prepares in one process and returns what a host would persist and reload after the restart. */
async function preparedAcrossRestart(): Promise<PreparedSiteUpdate> {
  const preparation = await prepareSiteUpdate({ ports: setup().ports, plan, approval });
  if (preparation.status !== 'prepared') throw new Error('expected a prepared update');
  return JSON.parse(JSON.stringify(preparation.prepared)) as PreparedSiteUpdate;
}

describe('prepareSiteUpdate / finishPreparedSiteUpdate — restart hand-off', () => {
  it('preparation gives readiness the exact captured backup and never applies', async () => {
    const fake = setup();
    const seen: Array<{ toVersion: string; optional: SiteUpdateReadinessOptions | undefined }> = [];
    const check = fake.ports.readiness.check;
    fake.ports.readiness.check = async (input, optional) => { seen.push({ toVersion: input.toVersion, optional }); return check(input, optional); };
    const controller = new AbortController();
    const preparation = await prepareSiteUpdate({ ports: fake.ports, plan, approval }, { signal: controller.signal });
    expect(preparation).toEqual({
      status: 'prepared',
      prepared: {
        plan,
        backupId: 'backup-1',
        steps: [
          { step: 'approval', status: 'done', detail: 'Approved by owner-1 for 0.7.3.' },
          { step: 'backup', status: 'done', detail: 'Backup backup-1 made of 0.7.3-next.2.' },
          { step: 'readiness', status: 'done', detail: 'Stored data is ready for 0.7.3.' },
        ],
      },
    });
    expect(seen).toEqual([{ toVersion: '0.7.3', optional: { signal: controller.signal, backupId: 'backup-1', fromVersion: '0.7.3-next.2' } }]);
    expect(fake.calls).toEqual(['createBackup', 'check:0.7.3']);
    expect(fake.state.liveVersion).toBe('0.7.3-next.2');
  });

  it('preparation stops with the inline result when the owner has not approved', async () => {
    const fake = setup();
    const preparation = await prepareSiteUpdate({ ports: fake.ports, plan, approval: undefined });
    expect(preparation.status).toBe('stopped');
    expect(preparation.status === 'stopped' && preparation.result.outcome).toBe('refused');
    expect(fake.calls).toEqual([]);
  });

  it('a reloaded preparation verifies the replacement without applying or backing up again', async () => {
    const prepared = await preparedAcrossRestart();
    const fake = setup();
    const result = await finishPreparedSiteUpdate({
      prepared, ports: { site: fake.ports.site, ids: fake.ports.ids }, apply: { status: 'landed', summary: 'Swapped in 0.7.3 after the restart.' },
    });
    expect(fake.calls).toEqual(['verifyUpdate:0.7.3']);
    expect(result.outcome).toBe('updated');
    expect(result.changes).toEqual(plan);
    expect(result.backupId).toBe('backup-1');
    expect(result.steps.map((s) => `${s.step}:${s.status}`)).toEqual(['approval:done', 'backup:done', 'readiness:done', 'apply:done', 'verify:done']);
    expect(result.steps[3]).toEqual({ step: 'apply', status: 'done', detail: 'Swapped in 0.7.3 after the restart.' });
    expect(prepared.steps).toHaveLength(3);
  });

  it('failed replacement verification rolls back on its own lifetime', async () => {
    const prepared = await preparedAcrossRestart();
    const run = new AbortController();
    const rollbackLifetime = new AbortController();
    const fake = setup({ verify: { status: 'unhealthy', reason: 'Blank page.' }, onCall: (name) => { if (name.startsWith('verifyUpdate:')) run.abort(); } });
    withCancellationAwareRollback(fake);
    const result = await finishPreparedSiteUpdate(
      { prepared, ports: { site: fake.ports.site, ids: fake.ports.ids }, apply: { status: 'landed', summary: 'Swapped in.' } },
      { signal: run.signal, rollbackSignal: rollbackLifetime.signal },
    );
    expect(result.outcome).toBe('rolled-back');
    expect(result.changes).toBeUndefined();
    expect(fake.calls).toEqual(['verifyUpdate:0.7.3', 'rollback:0.7.3-next.2:backup-1']);
    expect(fake.signals.at(-1)).toBe(rollbackLifetime.signal);
    expect(fake.state.liveVersion).toBe('0.7.3-next.2');
  });

  it('a confirmed failed replacement rolls back without a live check', async () => {
    const prepared = await preparedAcrossRestart();
    const fake = setup();
    const result = await finishPreparedSiteUpdate({ prepared, ports: { site: fake.ports.site, ids: fake.ports.ids }, apply: { status: 'failed' } });
    expect(fake.calls).toEqual(['rollback:0.7.3-next.2:backup-1']);
    expect(result.outcome).toBe('rolled-back');
    expect(result.errorId).toBe('ERR-FAKE-0000-0000-0001');
    expect(result.steps.at(-2)).toEqual({ step: 'apply', status: 'failed', detail: 'ERR-FAKE-0000-0000-0001: The deploy failed.' });
  });
});

describe('runSiteUpdate preflight', () => {
  it.each(['blocked', 'unavailable'] as const)('stops before backup when the check is %s', async status => {
    const fake = setup();
    const ports = { ...fake.ports, preflight: { check: async () => ({ status, reason: 'The checkpoint store is unavailable' }) } };
    const result = await runSiteUpdate({ ports, plan, approval });

    expect(result.outcome).toBe('blocked');
    expect(result.steps.at(-1)).toEqual({
      step: 'preflight', status: 'blocked', detail: 'The checkpoint store is unavailable.',
    });
    expect(fake.calls).toEqual([]);
  });

  it('passes the approved plan to preflight before making a backup', async () => {
    const fake = setup();
    const ports = {
      ...fake.ports,
      preflight: {
        async check({ plan: candidate }: { plan: Readonly<SiteUpdatePlan> }) {
          expect(candidate).toEqual(plan);
          expect(fake.calls).toEqual([]);
          return { status: 'passed' } as const;
        },
      },
    };
    const result = await runSiteUpdate({ ports, plan, approval });

    expect(result.outcome).toBe('updated');
    expect(result.steps.slice(0, 3).map(item => item.step)).toEqual(['approval', 'preflight', 'backup']);
  });

  it('stops when a preflight adapter throws and reports an incident reference', async () => {
    const fake = setup();
    const ports = {
      ...fake.ports,
      preflight: { check: async () => { throw new Error('private adapter diagnostics'); } },
    };
    const result = await runSiteUpdate({ ports, plan, approval });

    expect(result).toMatchObject({
      outcome: 'failed',
      summary: 'ERR-FAKE-0000-0000-0001: Update preflight could not run.',
    });
    expect(fake.calls).toEqual([]);
  });
});
