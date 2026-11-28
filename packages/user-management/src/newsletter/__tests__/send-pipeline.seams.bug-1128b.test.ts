import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { SendBatchJob } from '../ports.js';
import {
  InMemoryNewsletterAudienceSnapshotRepo,
  InMemoryNewsletterCampaignRepo,
  InMemoryNewsletterSendRepo,
  InMemoryNewsletterSubscriptionRepo,
} from '../repo.memory.js';
import { freezeAudience, resumeCampaign, type SendPipelineDeps } from '../send-pipeline.js';
import type { AudienceSnapshotRow, CampaignRecord, SendRow } from '../types.js';

const now = '2026-01-02T03:04:05.000Z';
const input = { workspaceId: 'ws', campaignId: 'campaign', listId: 'list' };

function fixture(ids: string[]) {
  const { workspaceId, campaignId, listId } = input;
  const snapshot: AudienceSnapshotRow = { id: 'snapshot', ...input, recipientCount: ids.length, createdAt: now };
  const campaign: CampaignRecord = {
    id: campaignId, workspaceId, listId, status: 'paused', subject: 'Hello', preheader: null,
    fromName: 'Sender', fromEmail: 'sender@example.test', replyTo: 'sender@example.test',
    scheduledAt: null, sendStartedAt: now, audienceSnapshotId: snapshot.id,
    counters: { recipients: ids.length, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 },
    version: 1, createdByPrincipal: 'owner', createdAt: now, updatedAt: now,
  };
  const rows = ids.map((id): SendRow => ({
    id, workspaceId, campaignId, audienceSnapshotId: snapshot.id, subscriberId: id,
    recipientEmail: 'reader@example.test', status: 'pending', attempts: 0, idempotencyKey: id,
    providerMessageId: null, lastError: null, nextAttemptAt: null, createdAt: now, updatedAt: now,
  }));
  const jobs: SendBatchJob[] = [];
  const unexpected = (): never => { throw new Error('Unexpected pipeline call'); };
  let eventId = 0;
  const deps: SendPipelineDeps = {
    campaignRepo: new InMemoryNewsletterCampaignRepo({ campaigns: [campaign] }),
    audienceSnapshotRepo: new InMemoryNewsletterAudienceSnapshotRepo(),
    sendRepo: new InMemoryNewsletterSendRepo({}, { initialRows: rows }),
    subscriptionRepo: new InMemoryNewsletterSubscriptionRepo(),
    clock: { nowIso: () => now }, ids: { newId: () => `event-${++eventId}` },
    outbox: {
      enqueue: async event => {
        assert.equal(event.name, 'newsletter.send.batch.claimed');
        const payload = event.payload as unknown as SendBatchJob;
        assert.deepEqual([payload.workspaceId, payload.campaignId, payload.audienceSnapshotId], [workspaceId, campaignId, snapshot.id]);
        jobs.push(payload);
      },
      claimPending: unexpected, markDelivered: unexpected, markFailed: unexpected,
    },
    subscriberDirectory: { getContact: unexpected, getContacts: unexpected },
    mailer: { capabilities: unexpected, send: unexpected, sendBatch: unexpected },
    bus: { publish: unexpected, publishBatch: unexpected, subscribe: unexpected, subscribeAll: unexpected },
    hooks: {} as SendPipelineDeps['hooks'], launchGateDeps: {} as SendPipelineDeps['launchGateDeps'],
    reportError: ({ error }) => { throw error; }, processOutbox: unexpected, isMailRateLimited: unexpected,
  };
  return { deps, snapshot, jobs };
}

test('BUG Q-JB01-21: campaign resume queues every pending send when opaque IDs cross a page boundary', async () => {
  const ids = [...Array.from({ length: 1000 }, (_, i) => `send-a${String(i).padStart(3, '0')}`), 'send-Z'];
  const { deps, jobs } = fixture(ids);
  await resumeCampaign({ deps, input });

  const queued = jobs.flatMap(job => job.sendIds);
  assert.equal(queued.includes('send-Z'), true);
  assert.equal(queued.length, 1001);
  assert.deepEqual(new Set(queued), new Set(ids));
});

test('BUG Q-JB01-35: freezing an existing audience returns send IDs beyond the first 100000', async () => {
  const ids = Array.from({ length: 100_001 }, (_, i) => `send-${String(i + 1).padStart(6, '0')}`);
  const { deps, snapshot, jobs } = fixture(ids);
  await deps.audienceSnapshotRepo.save(snapshot);

  const result = await freezeAudience({ deps, input });

  assert.deepEqual(result.snapshot, snapshot);
  assert.equal(result.sendIds.includes('send-100001'), true);
  assert.equal(result.sendIds.length, 100_001);
  assert.deepEqual(new Set(result.sendIds), new Set(ids));
  assert.deepEqual(jobs, []);
});
