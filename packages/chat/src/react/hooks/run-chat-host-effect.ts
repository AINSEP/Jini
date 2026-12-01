import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';

/** Run a host callback immediately and report synchronous throws and rejected promises. */
export function runChatHostEffect(
  { message, effect }: { message: string; effect: () => unknown },
  { onSettled, onResolved, report }: {
    onSettled?: () => void;
    onResolved?: (result: unknown) => void;
    report?: Pick<Logger, 'error'> | undefined;
  } = {},
): Promise<unknown> | undefined {
  const reportFailure = (error: unknown) => {
    const logger = report ?? createConsoleLogger({ prefix: '' });
    logger.error({ message }, { error });
  };

  let result: unknown;
  try {
    result = effect();
  } catch (error) {
    reportFailure(error);
    onSettled?.();
    return;
  }

  // A void action releases the composer's selection latch in the same event handler.
  if (result === undefined) {
    onResolved?.(result);
    onSettled?.();
    return;
  }
  const pending = Promise.resolve(result);
  if (!onResolved && !onSettled) return pending.catch(reportFailure);
  return pending
    .then((resolved) => { onResolved?.(resolved); })
    .catch(reportFailure)
    .finally(() => { onSettled?.(); });
}
