import { vi, type Mock } from 'vitest';
export const navigate: Mock<(...args: unknown[]) => void> = vi.fn();
