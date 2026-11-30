// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AdminApiError } from "@jini-ai/core/admin-runtime";
import { FetchQueryProvider, useFetchMutation, useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useMediaWrites } from "@jini-ai/cms/react/media/hooks/use-media-writes.hooks";
import { createFakeMediaPort } from "../hooks/fake-media-port.js";
import { bindMedia, type MediaDependencies } from "../hooks/use-media.hooks.js";
import { MediaFileReadFailure, readFileAsBase64, type Base64FileReader } from "../rules.js";

const copies = [
  { locale: "es", read: "no se pudo leer el archivo", upload: "no se pudo subir" },
  { locale: "ja", read: "ファイルを読み込めませんでした", upload: "アップロードに失敗しました" },
];

function failingReader({ error }: { error: unknown }, _optional = {}): Base64FileReader {
  return { error, result: null, onerror: null, onload: null, readAsDataURL() { this.onerror?.(); } };
}

function setup({ copy, readerError }: { copy: typeof copies[number]; readerError: unknown }, _optional = {}) {
  const store = createFakeMediaPort();
  const uploadMedia = vi.fn(store.uploadMedia);
  const port = { ...store, uploadMedia, listMediaGrid: vi.fn<MediaDependencies["port"]["listMediaGrid"]>() };
  const list: ReturnType<MediaDependencies["hooks"]["useGridPages"]> = {
    items: [], exactItem: null, counts: { all: 0, images: 0, videos: 0, trash: 0 }, retentionDays: 30,
    hasUntypedActive: false, error: null, hasMore: false, loadingMore: false, loadMoreError: null,
    loadMore: async () => {}, retryLoadMore: async () => {},
  };
  const read = vi.fn(({ file }: { file: File }) => readFileAsBase64({ file }, { createReader: () => failingReader({ error: readerError }) }));
  const useBoundMedia = bindMedia({
    hooks: { useFetchMutation, useFetchQuery, useInvalidate, useMediaWrites,
      useLocaleHook: () => copy.locale, useGridPages: () => list, useContentRefreshSubscription: () => {} },
    deps: { port, readFileAsBase64: read, maxJsonUploadBytes: 1024, sizeRefusalFromError: () => null,
      translate: ({ key }) => key === "failed to read file" ? copy.read : key === "upload failed" ? copy.upload : key,
      describeApiError: ({ e, fallback }) => e instanceof AdminApiError ? e.message : fallback },
  });
  const mounted = renderHook(() => useBoundMedia({ tab: "all" }), { wrapper: FetchQueryProvider });
  const input = document.createElement("input");
  Object.defineProperty(input, "files", { value: [new File(["broken"], "broken.png", { type: "image/png" })] });
  mounted.result.current.fileInputRef.current = input;
  act(() => mounted.result.current.openUpload({ currentTarget: document.createElement("button") }));
  return { ...mounted, store, uploadMedia, read };
}

it.each(copies)("$locale: translates a missing browser read diagnostic and never starts an upload", async copy => {
  const { result, uploadMedia, read, store } = setup({ copy, readerError: null });
  await act(async () => { await result.current.upload(); });
  expect(result.current.uploadError).toBe(copy.read);
  expect(result.current.uploading).toBe(false);
  expect(result.current.uploadOpen).toBe(true);
  expect(result.current.error).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  expect(uploadMedia).not.toHaveBeenCalled();
  await expect(store.listMedia()).resolves.toEqual({ media: [] });
});

it.each(copies)("$locale: keeps non-null browser diagnostics behind the safe upload fallback", async copy => {
  const cause = new DOMException("password=MEDIA_READ_CANARY", "NotReadableError");
  const { result, uploadMedia } = setup({ copy, readerError: cause });
  await act(async () => { await result.current.upload(); });
  expect(result.current.uploadError).toBe(copy.upload);
  expect(result.current.uploadError).not.toContain("MEDIA_READ_CANARY");
  expect(uploadMedia).not.toHaveBeenCalled();
});

it("marks only the built-in missing-diagnostic fallback as trusted read copy", async () => {
  const file = new File(["broken"], "broken.png");
  const failure: unknown = await readFileAsBase64({ file }, { createReader: () => failingReader({ error: null }) }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(MediaFileReadFailure);
  expect(failure).toMatchObject({ messageKey: "failed to read file", cause: null });
  const cause = new Error("failed to read file");
  await expect(readFileAsBase64({ file }, { createReader: () => failingReader({ error: cause }) })).rejects.toBe(cause);
  const { result, uploadMedia } = setup({ copy: copies[0]!, readerError: cause });
  await act(async () => { await result.current.upload(); });
  expect(result.current.uploadError).toBe(copies[0]!.upload);
  expect(uploadMedia).not.toHaveBeenCalled();
});

it("preserves a specific upload API diagnostic after a successful local read", async () => {
  const { result, read, uploadMedia } = setup({ copy: copies[0]!, readerError: null });
  read.mockResolvedValueOnce("cGl4ZWw=");
  uploadMedia.mockRejectedValueOnce(new AdminApiError({ message: "Storage quota reached", status: 507 }));
  await act(async () => { await result.current.upload(); });
  expect(result.current.uploadError).toBe("Storage quota reached");
  expect(uploadMedia).toHaveBeenCalledTimes(1);
  expect(result.current.uploadOpen).toBe(true);
});
