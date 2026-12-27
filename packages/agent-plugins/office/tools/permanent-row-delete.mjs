function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function targetFrom({ ref, expectedRevision }) {
  // A catalog revision is required to bind the operation to the version the caller saw.
  if (typeof ref !== 'string' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    fail('invalid-data', 'A row reference and a positive revision are required.');
  }
  return Object.freeze({ ref, expectedRevision });
}

function deletionCard({ toolId, target, label }) {
  return {
    toolId,
    errorCode: 'PERMANENT_DELETE',
    title: 'Permanently delete this row?',
    description: 'This removes the saved row and its revision history.',
    details: [
      { label: 'Row', value: label },
      { label: 'Reference', value: target.ref },
      { label: 'Revision', value: target.expectedRevision },
    ],
    warning: 'Permanent deletion cannot be undone.',
    danger: true,
    humanOnly: true,
    confirmLabel: 'Permanently delete',
  };
}

/** Bind a workspace-scoped revisioned store to the host's authorization and human card ports. */
export function bindPermanentRowDelete({ store, toolId, authorize, requestApproval, labelRow }) {
  return async ({ input, context }) => {
    // Installations without the host's authorization and visible approval ports cannot delete.
    if (!store || !authorize || !requestApproval) fail('missing-capability', 'The host has not connected permanent row deletion.');
    const target = targetFrom(input);
    const { ref, expectedRevision } = target;
    context.signal.throwIfAborted();
    await authorize({ context, target });
    const current = await store.read(ref);
    // A stale target should never be shown as the current row on an approval card.
    if (!current) fail('not-found', 'This row is no longer available.');
    if (current.revision !== expectedRevision) fail('stale-revision', 'This row changed. Read it again before requesting deletion.');

    context.signal.throwIfAborted();
    const spec = deletionCard({ toolId, target, label: labelRow(current.row) });
    const approval = await requestApproval({ context, spec });
    // Scheduled and agent answers cannot authorize an irreversible delete.
    if (approval?.confirmed !== true || approval.respondedBy !== 'human') return { removed: false };
    await authorize({ context, target });
    await store.transact(async tx => {
      context.signal.throwIfAborted();
      // Older host stores support reversible Trash only.
      if (!tx.delete) fail('missing-capability', 'This store does not support permanent deletion.');
      // Use the revision reviewed on the card inside the same transaction as history removal.
      await tx.delete(ref, expectedRevision);
    });
    return { removed: true };
  };
}
