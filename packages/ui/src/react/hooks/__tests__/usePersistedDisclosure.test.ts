// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePersistedDisclosure } from '../usePersistedDisclosure.js';

const RECENT_ACTIVITY_OPEN_KEY = 'jini.test.disclosure.open';

/** @file A persisted disclosure's open state: collapsed by default, toggles, persists in
 *  localStorage, and falls back to collapsed when storage throws. */

beforeEach(() => localStorage.removeItem(RECENT_ACTIVITY_OPEN_KEY));
afterEach(() => { vi.restoreAllMocks(); });

describe("usePersistedDisclosure", () => {
  it("reads each key on switch and toggles from its own stored value", () => {
    const other = 'other.panel';
    localStorage.setItem(RECENT_ACTIVITY_OPEN_KEY, "1");
    localStorage.setItem(other, "0");
    try {
      const { result, rerender } = renderHook(
        (storageKey: string) => usePersistedDisclosure({ storageKey }),
        { initialProps: RECENT_ACTIVITY_OPEN_KEY },
      );
      rerender(other);
      expect(result.current.open).toBe(false);
      act(() => result.current.toggle());
      expect(localStorage.getItem(other)).toBe("1");
      act(() => result.current.toggle());
      rerender(RECENT_ACTIVITY_OPEN_KEY);
      expect(result.current.open).toBe(true);
      expect(localStorage.getItem(other)).toBe("0");
    } finally {
      localStorage.removeItem(other);
    }
  });

  it("starts collapsed with nothing stored", () => {
    const { result } = renderHook(() => usePersistedDisclosure({ storageKey: RECENT_ACTIVITY_OPEN_KEY }));
    expect(result.current.open).toBe(false);
    expect(result.current.panelId).not.toBe("");
  });

  it("toggles open and closed, persisting each state", () => {
    const { result } = renderHook(() => usePersistedDisclosure({ storageKey: RECENT_ACTIVITY_OPEN_KEY }));
    act(() => result.current.toggle());
    expect(result.current.open).toBe(true);
    expect(localStorage.getItem(RECENT_ACTIVITY_OPEN_KEY)).toBe("1");
    act(() => result.current.toggle());
    expect(result.current.open).toBe(false);
    expect(localStorage.getItem(RECENT_ACTIVITY_OPEN_KEY)).toBe("0");
  });

  it("restores the persisted open state on a fresh mount", () => {
    localStorage.setItem(RECENT_ACTIVITY_OPEN_KEY, "1");
    const { result } = renderHook(() => usePersistedDisclosure({ storageKey: RECENT_ACTIVITY_OPEN_KEY }));
    expect(result.current.open).toBe(true);
  });

  it("falls back to collapsed when reading storage throws, and still toggles when writing throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => usePersistedDisclosure({ storageKey: RECENT_ACTIVITY_OPEN_KEY }));
    expect(result.current.open).toBe(false);
    act(() => result.current.toggle());
    expect(result.current.open).toBe(true);
  });
});
