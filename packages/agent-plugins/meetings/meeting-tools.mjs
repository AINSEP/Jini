async function confirmed(approve, details) {
  if (await approve(details) !== true) throw new Error('The meeting action was not approved.');
}

/** The embedding supplies a recorder and a conversation-bound document store. */
export function bindMeetingTools({ recorder, captureTarget, documents, approve }) {
  return {
    async recording_start(_input, context) {
      const target = await captureTarget(context);
      if (!target?.client) throw new Error('No recording window is available.');
      await confirmed(approve, { ...context, action: 'start_microphone', target: target.label });
      const current = await captureTarget(context);
      if (current?.client !== target.client) throw new Error('The recording window changed after approval.');
      return recorder.start({ client: target.client, conversationId: context.conversationId });
    },
    recording_status() {
      return recorder.status();
    },
    recording_stop({ id }) {
      return recorder.stop(id);
    },
    async recording_discard({ id }, context) {
      const target = recorder.discardTarget(id);
      await confirmed(approve, { ...context, action: 'discard_recording', target });
      return recorder.discard(id, target);
    },
    recording_open({ reference }, context) {
      return documents.open({ reference, context });
    },
    async recording_prepare_review({ reference }, context) {
      // This port must assert that a transcript is selected in this particular conversation.
      const file = await documents.getSelectedTranscript({ reference, context });
      if (!file?.revision || !context.conversationId) throw new Error('Select a transcript within this conversation.');
      await confirmed(approve, { ...context, action: 'share_transcript', target: { reference, name: file.name } });
      const current = await documents.getSelectedTranscript({ reference, context });
      if (!current || file.revision !== current.revision) throw new Error('The transcript changed after approval.');
      await documents.grant({ reference, revision: file.revision, context });
      return file;
    },
  };
}
