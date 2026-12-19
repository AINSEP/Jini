// Stay alive until the parent kills us. Bound the lifetime even if cleanup regresses.
process.once('message', () => setTimeout(() => process.exit(1), 10_000));
