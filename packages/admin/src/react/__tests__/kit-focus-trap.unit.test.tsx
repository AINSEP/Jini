import { render } from "@testing-library/react";
import { useRef } from "react";
import { expect, it } from "vitest";

import { useFocusTrap } from "../kit-focus-trap.js";

function Dialog() {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap({ containerRef: ref });
  return <div ref={ref} role="dialog" aria-modal="true"><button type="button" autoFocus>inside</button></div>;
}

it("returns focus to the opener of a dialog with an autoFocus child", () => {
  const screen = (open: boolean) => <><button type="button">opener</button>{open && <Dialog />}</>;
  const view = render(screen(false));
  const opener = view.getByRole("button", { name: "opener" });
  opener.focus();
  view.rerender(screen(true));

  view.rerender(screen(false));

  expect(document.activeElement).toBe(opener);
});
