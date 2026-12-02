import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it } from 'vitest';
import { MemoryPortsProvider, useMemoryPorts, type MemoryPorts } from '../react/MemoryPorts.js';

function makePorts({ enabled }: { enabled: boolean }): MemoryPorts {
  return {
    config: { patchConfig: async () => true },
    entries: {
      fetchMemoryList: async () => ({ entries: [], rootDir: '/memory', index: 'INDEX', enabled }),
      fetchMemoryTree: async () => [], fetchMemoryEntry: async () => null,
      saveMemoryEntry: async () => null, deleteMemoryEntry: async () => true, saveMemoryIndex: async () => true,
    },
    extractions: { fetchExtractions: async () => [], deleteExtraction: async () => true, clearExtractionHistory: async () => true },
    connectors: {
      fetchMemoryConnectors: async () => [], fetchConnectorStatuses: async () => ({}),
      connectConnector: async () => ({ connector: null }), suggestConnectorMemories: async () => null,
      saveMemoryEntry: async () => null, readPendingConnectorAuthIds: () => new Set(),
      writePendingConnectorAuthIds: () => {}, notifyConnectorsChanged: () => {},
    },
  };
}

it('fails at composition when no memory host is bound', () => {
  expect(() => renderHook(() => useMemoryPorts())).toThrow(new Error('Memory hooks require MemoryPortsProvider'));
});

it('uses the nearest host and keeps independent memory trees isolated', async () => {
  const outer = makePorts({ enabled: false });
  const inner = makePorts({ enabled: true });
  const first = renderHook(() => useMemoryPorts(), {
    wrapper: ({ children }: { children: ReactNode }) => <MemoryPortsProvider ports={outer}>{children}</MemoryPortsProvider>,
  });
  const second = renderHook(() => useMemoryPorts(), {
    wrapper: ({ children }: { children: ReactNode }) => <MemoryPortsProvider ports={outer}><MemoryPortsProvider ports={inner}>{children}</MemoryPortsProvider></MemoryPortsProvider>,
  });
  expect(first.result.current).toBe(outer);
  expect(second.result.current).toBe(inner);
  expect(await first.result.current.entries.fetchMemoryList()).toEqual({ entries: [], rootDir: '/memory', index: 'INDEX', enabled: false });
  expect(await second.result.current.entries.fetchMemoryList()).toEqual({ entries: [], rootDir: '/memory', index: 'INDEX', enabled: true });
});
