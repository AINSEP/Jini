import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useState } from 'react';
import { runWatchedAction, type WatchBinding } from '@jini-ai/agentic/core';
import { resolveHandleSelector } from '@jini-ai/core/agent-handles';
import { verifyStandingDraftRecovery } from '@jini-ai/ui/panel-kit';
import {
  POST_DRAFT_RESTORE_HANDLE, PostAutosaveRecoveryBanner, serializePostDraftRestore,
} from '../../../packages/admin/src/posts/editor/notices/PostAutosaveRecoveryBanner.js';

const draft = {
  bodyFormat: 'doc' as const, bodyJson: { type: 'doc' },
  title: 'Recovered', slug: 'recovered', baseVersion: 3,
  savedAt: '2026-12-01T00:00:00Z', savedByPrincipalId: 'editor',
};
const input = () => serializePostDraftRestore({ id: 'post-1', draftRevision: 'draft-1' });
const inputs: ReturnType<typeof input>[] = [];
const port = {
  readDraftRecoveryBasis: async () => ({ autosave: draft, savedVersion: 3 }),
};

function PostDraftFixture() {
  const [workingCopy, setWorkingCopy] = useState('Saved');
  const [restored, setRestored] = useState(false);
  const [mount, setMount] = useState(0);

  // Both the direct click and the watched submit go through the real notice's onRestore.
  const restore = (): void => {
    inputs.push(input());
    setWorkingCopy(draft.title);
    setRestored(true);
  };

  Object.assign(window, { restoreFixture: createWatchFixture({ replace: () => setMount(n => n + 1), edit: () => setWorkingCopy('My edit') }) });
  return (
    <main>
      <input aria-label="Working copy" value={workingCopy} readOnly />
      {!restored && <PostAutosaveRecoveryBanner key={mount} recoverableDraft={draft} serverUpdatedAt="2026-11-30T00:00:00Z"
        onRestore={restore} onDiscard={() => { throw new Error('Unexpected discard'); }}
        t={key => key} standingDraftRecoveryMessage={() => 'Recovered draft'} />}
    </main>
  );
}

function createWatchFixture({ replace, edit }: { replace: () => void; edit: () => void }) {
  const controller = new AbortController();
  const { promise, resolve: release } = Promise.withResolvers<void>();
  const workingCopy = () => document.querySelector('input')!.value;
  const binding: WatchBinding = {
    submitHandle: POST_DRAFT_RESTORE_HANDLE,
    resolveSubmit: ({ handle }) => {
      const button = document.querySelector<HTMLButtonElement>(resolveHandleSelector({ handle }));
      return button && !button.disabled ? { identity: button, readInput: input, submit: () => button.click() } : undefined;
    },
    prepare: async ({ signal }) => {
      await promise;
      if (workingCopy() !== 'Saved') return 'review';
      const verification = await verifyStandingDraftRecovery({
        id: 'post-1', principalId: 'editor', readPrincipalId: () => 'editor', draft, savedVersion: 3, port,
      }, { signal });
      if (verification === 'current') return 'ready';
      if (verification === 'interrupted') return 'unavailable';
      return verification;
    },
  };
  return {
    state: () => ({ workingCopy: workingCopy(), inputs: [...inputs] }),
    watch: () => runWatchedAction({ binding, input: input(), signal: controller.signal }),
    release,
    abort: () => controller.abort(),
    edit: () => flushSync(edit),
    replace: () => flushSync(replace),
  };
}

createRoot(document.getElementById('root')!).render(<PostDraftFixture />);
