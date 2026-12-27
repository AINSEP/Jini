import { render } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useFocusTrap } from "../use-focus-trap.hooks";

/**
 * @file `useFocusTrap` — the Tab containment an `aria-modal="true"` div dialog promises. The
 * attribute tells assistive technology the background is unavailable; without this, Tab walked
 * straight out of the dialog onto page controls behind it.
 *
 * Asserts on the dispatched event's own `defaultPrevented` (the listener is a native `document`
 * listener, not a React handler, so root delegation does not apply) and on `document.activeElement`.
 */

function Dialog({ label, trapped = true }: { label: string; trapped?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap({ containerRef: ref }, { active: trapped });
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
      <button type="button">{label} first</button>
      <button type="button" disabled>
        {label} disabled
      </button>
      <input aria-label={`${label} field`} />
      <button type="button">{label} last</button>
    </div>
  );
}

function tab(target: Element, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name);
  if (!found) throw new Error(`no button "${name}"`);
  return found;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useFocusTrap", () => {
  it("Tab on the last focusable element wraps to the first instead of leaving the dialog", () => {
    render(
      <>
        <button type="button">page behind</button>
        <Dialog label="A" />
      </>,
    );
    button("A last").focus();

    const event = tab(button("A last"));

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button("A first"));
  });

  it("Shift+Tab on the first focusable element wraps to the last", () => {
    render(<Dialog label="A" />);
    button("A first").focus();

    const event = tab(button("A first"), true);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button("A last"));
  });

  it("Tab in the middle of the dialog is left to the browser", () => {
    render(<Dialog label="A" />);
    const field = document.querySelector("input")!;
    field.focus();

    const event = tab(field);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(field);
  });

  it("Tab while focus is outside the dialog pulls it back to the first element", () => {
    render(
      <>
        <button type="button">page behind</button>
        <Dialog label="A" />
      </>,
    );
    button("page behind").focus();

    const event = tab(button("page behind"));

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button("A first"));
  });

  it("only the most recently opened trap acts when two are open at once", () => {
    render(
      <>
        <Dialog label="Outer" />
        <Dialog label="Inner" />
      </>,
    );
    button("Inner last").focus();

    tab(button("Inner last"));

    expect(document.activeElement).toBe(button("Inner first"));
  });

  it("the outer trap takes over again once the inner one closes", () => {
    const { rerender } = render(
      <>
        <Dialog label="Outer" />
        <Dialog label="Inner" />
      </>,
    );
    rerender(<Dialog label="Outer" />);
    button("Outer last").focus();

    tab(button("Outer last"));

    expect(document.activeElement).toBe(button("Outer first"));
  });

  it("does nothing while inactive", () => {
    render(<Dialog label="A" trapped={false} />);
    button("A last").focus();

    const event = tab(button("A last"));

    expect(event.defaultPrevented).toBe(false);
  });

  it("returns focus to the element that opened the dialog when the trap closes", () => {
    const { rerender } = render(<button type="button">opener</button>);
    button("opener").focus();
    rerender(
      <>
        <button type="button">opener</button>
        <Dialog label="A" />
      </>,
    );
    button("A first").focus();

    rerender(<button type="button">opener</button>);

    expect(document.activeElement).toBe(button("opener"));
  });

  it("returns focus on deactivate even while the dialog stays mounted", () => {
    const { rerender } = render(<button type="button">opener</button>);
    button("opener").focus();
    rerender(
      <>
        <button type="button">opener</button>
        <Dialog label="A" />
      </>,
    );
    button("A first").focus();

    rerender(
      <>
        <button type="button">opener</button>
        <Dialog label="A" trapped={false} />
      </>,
    );

    expect(document.activeElement).toBe(button("opener"));
  });

  it("leaves focus alone on close when the opener has left the document", () => {
    const { rerender } = render(<button key="opener" type="button">opener</button>);
    button("opener").focus();
    rerender(
      <>
        <button key="other" type="button">other</button>
        <Dialog label="A" />
      </>,
    );
    button("A first").focus();

    expect(() => rerender(<button key="other" type="button">other</button>)).not.toThrow();
    expect(document.activeElement).not.toBe(button("other"));
  });

  it("ignores keys other than Tab", () => {
    render(<Dialog label="A" />);
    button("A last").focus();
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });

    button("A last").dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it("Shift+Tab while focus is outside the dialog pulls it back to the last element", () => {
    render(
      <>
        <button type="button">page behind</button>
        <Dialog label="A" />
      </>,
    );
    button("page behind").focus();

    const event = tab(button("page behind"), true);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button("A last"));
  });

  it("leaves Tab to the browser when the dialog has nothing focusable", () => {
    function Empty() {
      const ref = useRef<HTMLDivElement | null>(null);
      useFocusTrap({ containerRef: ref });
      return <div ref={ref} role="dialog" aria-modal="true"><p>Read only</p></div>;
    }
    render(<><button type="button">page behind</button><Empty /></>);
    button("page behind").focus();

    expect(tab(button("page behind")).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(button("page behind"));
  });

  it("leaves Tab alone while the trapped container is not mounted", () => {
    function Detached() {
      const ref = useRef<HTMLDivElement | null>(null);
      useFocusTrap({ containerRef: ref });
      return <button type="button">outside any container</button>;
    }
    render(<Detached />);
    button("outside any container").focus();

    expect(tab(button("outside any container")).defaultPrevented).toBe(false);
  });

  it("returns focus to a neighbouring control when closing also removes the opener", () => {
    function Screen({ opener, open }: { opener: boolean; open: boolean }) {
      return <>{opener && <button>Open</button>}<button>Next action</button>{open && <Dialog label="A" />}</>;
    }
    const { rerender } = render(<Screen opener open={false} />);
    button("Open").focus();
    rerender(<Screen opener open />);
    button("A first").focus();

    rerender(<Screen opener={false} open={false} />);

    expect(document.activeElement).toBe(button("Next action"));
  });

  it("restores nothing on close when focus already started inside the dialog", () => {
    function AutoFocused({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement | null>(null);
      useFocusTrap({ containerRef: ref }, { active: open });
      // The case under test: a child took focus before the trap activated.
      return <div ref={ref} role="dialog" aria-modal="true"><button type="button" autoFocus>inside</button><button type="button">other</button></div>;
    }
    const { rerender } = render(<><button type="button">page behind</button><AutoFocused open /></>);
    expect(document.activeElement).toBe(button("inside"));
    button("other").focus();

    rerender(<><button type="button">page behind</button><AutoFocused open={false} /></>);

    expect(document.activeElement).toBe(button("other"));
  });
});

function AutoFocusDialog() {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap({ containerRef: ref });
  return <div ref={ref} role="dialog" aria-modal="true"><button type="button" autoFocus>inside</button></div>;
}

it.each([["plain", false], ["StrictMode", true]] as const)("returns focus to the opener of a dialog with an autoFocus child (%s)", (_name, strict) => {
  const screen = (open: boolean) => <><button type="button">opener</button>{open && <AutoFocusDialog />}</>;
  const { rerender } = render(screen(false), { reactStrictMode: strict });
  button("opener").focus();
  rerender(screen(true));
  expect(document.activeElement).toBe(button("inside"));

  rerender(screen(false));

  expect(document.activeElement).toBe(button("opener"));
});

function Nested({ inner }: { inner: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap({ containerRef: ref });
  return <div ref={ref} role="dialog" aria-modal="true"><button type="button">open inner</button>{inner && <Dialog label="Inner" />}</div>;
}

it("returns focus to the first opener when nested dialogs close together", () => {
  const screen = (outer: boolean, inner = false) => <><button type="button">opener</button>{outer && <Nested inner={inner} />}</>;
  const { rerender } = render(screen(false));
  button("opener").focus();
  rerender(screen(true));
  button("open inner").focus();
  rerender(screen(true, true));
  button("Inner first").focus();

  rerender(screen(false));

  expect(document.activeElement).toBe(button("opener"));
});

function BoundaryDialog({ edge }: { edge: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap({ containerRef: ref });
  return <div ref={ref} role="dialog" aria-modal="true">
    {edge}
    <button>enabled first</button>
    <button>enabled last</button>
    {edge}
  </div>;
}

it.each(["button", "input", "select", "textarea"] as const)("excludes disabled %s controls at both boundaries", (tag) => {
  const edge = tag === "button" ? <button disabled>disabled edge</button>
    : tag === "input" ? <input disabled />
    : tag === "select" ? <select disabled><option>edge</option></select>
    : <textarea disabled />;
  render(<BoundaryDialog edge={edge} />);
  button("enabled last").focus();
  expect(tab(button("enabled last")).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(button("enabled first"));
  expect(tab(button("enabled first"), true).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(button("enabled last"));
});

it.each([
  ["hidden attribute", <button hidden>hidden edge</button>],
  ["display none", <span style={{ display: "none" }}><button>hidden edge</button></span>],
  ["visibility hidden", <button style={{ visibility: "hidden" }}>hidden edge</button>],
  ["inert ancestor", <span inert><button>hidden edge</button></span>],
])("skips %s controls at both boundaries", (_kind, edge) => {
  render(<BoundaryDialog edge={edge} />);
  button("enabled last").focus();
  expect(tab(button("enabled last")).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(button("enabled first"));
  expect(tab(button("enabled first"), true).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(button("enabled last"));
});

it.each([
  ["link", <a href="/example">edge link</a>],
  ["select", <select aria-label="edge select"><option>edge</option></select>],
  ["textarea", <textarea aria-label="edge textarea" />],
  ["tabindex", <span tabIndex={0}>edge tabindex</span>],
])("wraps between focusable %s boundaries and excludes hidden inputs", (_kind, edge) => {
  render(<BoundaryDialog edge={<><input type="hidden" />{edge}</>} />);
  const elements = document.querySelectorAll<HTMLElement>("a, select, textarea, [tabindex]");
  const first = elements[0]!;
  const last = elements[elements.length - 1]!;
  last.focus();
  expect(tab(last).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(tab(first, true).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(last);
});

it("honors a widget that already handled Tab", () => {
  render(<Dialog label="A" />);
  const last = button("A last");
  last.focus();
  last.addEventListener("keydown", event => event.preventDefault(), { once: true });

  expect(tab(last).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(last);
});

it.each([[false, "first"], [true, "last"]] as const)(
  "moves focus from the dialog root to the correct edge (shift=%s)", (shift, edge) => {
    const { getByRole } = render(<Dialog label="A" />);
    const root = getByRole("dialog");
    root.focus();

    expect(tab(root, shift).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button("A " + edge));
  },
);

it("includes a native summary and excludes a native control with negative tabindex", () => {
  const { container } = render(<BoundaryDialog edge={
    <><button tabIndex={-2}>programmatic only</button><details><summary>details</summary></details></>
  } />);
  const last = container.querySelectorAll("summary")[1]!;
  last.focus();

  expect(tab(last).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(container.querySelector("summary"));
});

it("traps focus independently in an iframe and the parent document", () => {
  render(<><Dialog label="Parent" /><iframe title="Child document" /></>);
  const child = document.querySelector("iframe")!.contentDocument!;
  const childRoot = child.body.appendChild(child.createElement("div"));
  const dialog = render(<Dialog label="Child" />, { container: childRoot });
  const [first, , last] = childRoot.querySelectorAll("button");

  last!.focus();
  expect(tab(last!).defaultPrevented).toBe(true);
  expect(child.activeElement).toBe(first);

  button("Parent last").focus();
  expect(tab(button("Parent last")).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(button("Parent first"));
  dialog.unmount();
});
