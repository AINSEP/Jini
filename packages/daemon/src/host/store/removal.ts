export function conversationRemovalEvents() {
  const listeners = new Set<(input: { id: string }) => Promise<void>>();
  return {
    onRemoved(listener: (input: { id: string }) => Promise<void>) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async removed(input: { id: string }) {
      await Promise.all([...listeners].map(listener => listener(input)));
    },
  };
}
