// @vitest-environment jsdom
import { act, renderHook as renderBareHook } from "@testing-library/react";
import { usePanelPosition as uiUsePanelPosition, useSelectDropdown as uiUseSelectDropdown } from "@jini-ai/ui/admin-widgets";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { AdminKitProvider } from "../../../../react/kit.js";
import { fakeAdminKit } from "../../../../react/testing-kit.js";

import { usePanelPosition, useSelectDropdown as useKitSelectDropdown, type WidgetSelectOption as SelectOption } from "../../../../react/kit.js";

/** Drives the kit's two-object hook from the flat fixture below (`disabled` is the optional object). */
function useSelectDropdown({ disabled, ...required }: { value: string; onChange: (value: string) => void; options: SelectOption[]; disabled?: boolean | undefined }) {
  return useKitSelectDropdown(required, { disabled });
}

/** Renders under the fake admin kit, with the real UI-library pieces these assertions are about swapped in. */
const wrapperKit = fakeAdminKit({ hooks: { usePanelPosition: uiUsePanelPosition, useSelectDropdown: uiUseSelectDropdown } });
function wrapper({ children }: { children: ReactNode }) {
  return <AdminKitProvider kit={wrapperKit}>{children}</AdminKitProvider>;
}
function renderHook<Result, Props>(callback: (props: Props) => Result, options: { initialProps?: Props } = {}) {
  return renderBareHook(callback, { ...options, wrapper });
}

/** Kit adapter contracts; the live helper assertions are in the UI package's Select.helpers suite. */

const FEW_OPTIONS: SelectOption[] = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Bravo" },
  { value: "c", label: "Charlie" },
];

/** A stand-in trigger element with a stubbed `getBoundingClientRect()` — `computePosition` reads
 * nothing else off it. */
function fakeTrigger(rect: Partial<DOMRect>): HTMLElement {
  const el = document.createElement("button");
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {}, ...rect,
  } as DOMRect);
  return el;
}

function withInnerHeight(height: number, run: () => void) {
  const original = window.innerHeight;
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
  try {
    run();
  } finally {
    Object.defineProperty(window, "innerHeight", { value: original, configurable: true });
  }
}

describe("usePanelPosition — scroll/resize reposition guard", () => {
  // `reposition()`'s own `if (!el) return;` — the trigger ref can read null if the trigger element
  // is no longer mounted by the time a scroll/resize fires while the panel is still open. No
  // product path drives this through the full `<Select>` component today (the trigger button is
  // always rendered alongside the panel), so it's exercised directly against this extracted hook,
  // whose own doc names this split's purpose as making exactly this kind of internal branch
  // testable without mounting the whole dropdown.
  it("is a safe no-op when the trigger ref is null when a scroll fires", () => {
    const triggerRef = { current: null };
    const { result } = renderHook(() =>
      usePanelPosition({
        open: true,
        triggerRef,
        panelRef: { current: null },
        searchInputRef: { current: null },
        showSearch: false,
        onOutOfView: vi.fn(),
      }),
    );
    const before = result.current.position;

    expect(() => act(() => window.dispatchEvent(new Event("scroll")))).not.toThrow();
    expect(result.current.position).toBe(before);
  });
});

describe("useSelectDropdown", () => {
  function hookProps(overrides: Partial<{ value: string; options: SelectOption[]; disabled: boolean; onChange: (value: string) => void }> = {}) {
    return {
      value: overrides.value ?? "",
      onChange: overrides.onChange ?? vi.fn(),
      options: overrides.options ?? FEW_OPTIONS,
      disabled: overrides.disabled,
    };
  }

  // These three pin `openPanel`'s initial-highlight branches (`ui.spec.md`'s keyboard-nav contract
  // begins from wherever this lands) — reachable only by driving the full portaled dialog before,
  // now asserted directly against the hook's own state.
  it("openPanel highlights the current value's row when it matches an option", () => {
    const { result } = renderHook(() => useSelectDropdown(hookProps({ value: "b" })));
    act(() => result.current.openPanel());
    expect(result.current.open).toBe(true);
    expect(result.current.highlightedIndex).toBe(1); // FEW_OPTIONS[1] is "b"
  });

  it("openPanel highlights the first row when the value matches no option", () => {
    const { result } = renderHook(() => useSelectDropdown(hookProps({ value: "does-not-exist" })));
    act(() => result.current.openPanel());
    expect(result.current.highlightedIndex).toBe(0);
  });

  it("openPanel highlights nothing when there are no options at all", () => {
    const { result } = renderHook(() => useSelectDropdown(hookProps({ options: [] })));
    act(() => result.current.openPanel());
    expect(result.current.highlightedIndex).toBe(-1);
  });

  it("openPanel is a no-op while disabled", () => {
    const { result } = renderHook(() => useSelectDropdown(hookProps({ disabled: true })));
    act(() => result.current.openPanel());
    expect(result.current.open).toBe(false);
  });

  // `handleTriggerKeyDown`'s own guard (`if (disabled || open) return`) is unreachable through real
  // keyboard interaction for the `open` half: once the panel opens, focus always moves off the
  // trigger (into the search input or the panel itself — see the layout effect's own comment), so
  // no real keydown ever reaches the trigger's handler while `open` is true. Calling the hook's
  // returned function directly is the honest way to pin that half of the guard rather than
  // fabricating a DOM sequence the component can't actually produce.
  it("handleTriggerKeyDown no-ops once the panel is already open, mirroring the disabled no-op", () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useSelectDropdown(hookProps({ options: FEW_OPTIONS, onChange })));
    act(() => result.current.openPanel());
    expect(result.current.open).toBe(true);
    const highlightBefore = result.current.highlightedIndex;

    act(() => {
      result.current.handleTriggerKeyDown({
        key: "Enter",
        preventDefault: vi.fn(),
      } as unknown as React.KeyboardEvent<HTMLButtonElement>);
    });

    expect(result.current.open).toBe(true); // unchanged
    expect(result.current.highlightedIndex).toBe(highlightBefore); // openPanel was not re-invoked
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closePanel resets position to null, forcing the measure-then-focus sequence to redo on the next open", () => {
    withInnerHeight(800, () => {
      const { result } = renderHook(() => useSelectDropdown(hookProps()));
      const trigger = fakeTrigger({ top: 100, bottom: 130, left: 20, width: 200 }) as HTMLButtonElement;
      result.current.triggerRef.current = trigger;
      act(() => result.current.openPanel());
      expect(result.current.position).toMatchObject({ top: 134, left: 20, width: 200 });

      act(() => result.current.closePanel({ refocusTrigger: false }));
      expect(result.current.open).toBe(false);
      expect(result.current.position).toBeNull();

      vi.mocked(trigger.getBoundingClientRect).mockReturnValue({ top: 200, bottom: 230, left: 80, width: 240 } as DOMRect);
      act(() => result.current.openPanel());
      expect(result.current.open).toBe(true);
      expect(result.current.position).toMatchObject({ top: 234, left: 80, width: 240 });
    });
  });
});
