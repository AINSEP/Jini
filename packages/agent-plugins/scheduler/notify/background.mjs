export function createBackgroundMode({ read, write, setLoginItem }) {
  let recording;
  return {
    async shouldAsk({ routine }) {
      return routine.job?.kind === 'agent-run' && routine.schedule.kind !== 'once' &&
        routine.enabled && !routine.approvalPending && (await read()) == null;
    },
    record({ answer }) {
      recording ??= (async () => {
        await setLoginItem(answer);
        await write(answer);
      })().finally(() => { recording = undefined; });
      return recording;
    },
  };
}
