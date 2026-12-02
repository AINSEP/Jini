// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AdminPost } from "../api/posts-api.types.js";
import { usePostRowMenuHandleMap } from "../hooks/use-posts.hooks.js";

const POST: AdminPost = {
  id: "p1", workspaceId: "workspace", kind: "post", title: "Hello World", slug: "hello-world",
  bodyJson: {}, status: "published", updatedAt: "2026-08-01T00:00:00.000Z", version: 1,
};
// The host supplies handle policy; the hook only memoizes the supplied builder's result.
const deps = {
  buildPostRowMenuHandleMap: ({ posts }: { posts: AdminPost[] | null }) =>
    new Map((posts ?? []).map(post => [post.id, `posts-row-${post.id}`])),
};

// `usePostRowMenuHandleMap` used to be a `useMemo` inline in `Posts.tsx`'s own component body
// (2026-09-03 relocation pass, moving derived-logic computations out of `.tsx` files and into their
// hooks). Direct test added here since the move is what makes it reachable outside a full
// `<Posts />` render.
describe("usePostRowMenuHandleMap", () => {
  it("keys the handle by post id using the injected builder", () => {
    const { result } = renderHook(() => usePostRowMenuHandleMap({ posts: [POST], deps }));
    expect(result.current.get(POST.id)).toBe(`posts-row-${POST.id}`);
  });

  it("returns an empty map for null posts", () => {
    const { result } = renderHook(() => usePostRowMenuHandleMap({ posts: null, deps }));
    expect(result.current.size).toBe(0);
  });
});
