const saveLimitMs = 10_000;
/** The `code` of the error a hung save rejects with. */
export const SAVE_TIMEOUT = 'OFFICE_SAVE_TIMEOUT';

/**
 * Rejects when a save hangs, so nothing waits for it forever. The request itself goes on: it carries
 * the revision it was based on, so the server refuses it once a newer edit is saved.
 */
export async function limitSave(saving: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(
      new Error('Saving took too long, so your last changes may be missing.'), { code: SAVE_TIMEOUT },
    )), saveLimitMs);
  });
  try { await Promise.race([saving, late]); }
  finally { clearTimeout(timer); }
}
