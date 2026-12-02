// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { postsListNotice } from "../Posts.js";

/**
 * `postsListNotice` — pulled out of `Posts` (2026-08-06, complexity pass, fourth pass; see its own
 * doc). The host screen suite exercises these states end to end through the full component; these
 * pin the function's own branch decisions directly.
 */
describe("postsListNotice", () => {
  it("returns the error notice when there is an error and no list yet", () => {
    const notice = postsListNotice({ posts: null, error: "boom", t: (key) => key });
    expect(notice).not.toBeNull();
  });

  it("returns the loading notice when there is no list and no error", () => {
    const notice = postsListNotice({ posts: null, error: null, t: (key) => key });
    expect(notice).not.toBeNull();
  });

  it("prioritizes the error branch over the loading branch when both conditions could apply", () => {
    render(<>{postsListNotice({ posts: null, error: "boom", t: (key) => key })}</>);
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.queryByText("Loading posts…")).not.toBeInTheDocument();
  });

  it("returns null once the list has loaded, even with an error set (the inline-banner case)", () => {
    expect(postsListNotice({ posts: [], error: "a later error", t: (key) => key })).toBeNull();
  });
});

