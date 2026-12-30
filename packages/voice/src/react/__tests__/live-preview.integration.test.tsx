// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useImperativeHandle, useMemo, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PushToTalkMicButton } from "../PushToTalkMicButton.js";
import { useComposerVoiceInput, type ComposerTextHandle } from "../use-composer-voice-input.hooks.js";
import type { TranscriptionResult } from "../../contracts/speech-transcription.js";
import { performSpaceHold } from "../../testing/space-hold.js";
import { deferred, fakeCapture, fakeSource, transcript } from "./fixtures.js";

/**
 * The composer joins an insertion onto the draft it last rendered, read through a ref, as a real
 * chat composer does from outside a render. A preview removed without a rerender would be counted
 * twice here.
 */
function Composer({ source, mic = true, generation = 0 }: {
  source: ReturnType<typeof rig>["source"]; mic?: boolean; generation?: number;
}) {
  const [draft, setDraft] = useState("");
  const rendered = useRef(draft);
  rendered.current = draft;
  const { composerHandle, insertTranscript } = useComposerVoiceInput<ComposerTextHandle>();
  useImperativeHandle(composerHandle, () => ({
    insertText: (text) => setDraft(rendered.current.trim() ? rendered.current.trimEnd() + " " + text : text),
  }), []);
  const memo = useMemo(() => source, [source]);
  return (
    <form className="jini-composer">
      <div>{mic ? <PushToTalkMicButton source={memo} onTranscript={insertTranscript} /> : null}</div>
      <textarea key={generation} className="jini-composer-input" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button type="button" onClick={() => setDraft("")}>Send</button>
    </form>
  );
}

function rig() {
  const final = deferred<TranscriptionResult>();
  let preview: ((text: string) => void) | undefined;
  const source = fakeSource({ createCapture: () => fakeCapture({
    start: async (options) => { preview = options?.onPreview; },
    stopAndTranscribe: () => final.promise,
  }) });
  return {
    source,
    hear: (text: string) => act(async () => { preview?.(text); }),
    finish: (text: string) => act(async () => { final.resolve(transcript(text)); }),
    fail: () => act(async () => { final.reject(new Error("provider")); }),
  };
}

const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

async function mount(source: ReturnType<typeof rig>["source"]) {
  const view = render(<Composer source={source} />);
  const button = await waitFor(() => screen.getByRole("button", { name: "Hold to talk" }));
  await flush();
  return { view, button };
}

async function press(button: HTMLElement) {
  fireEvent.pointerDown(button);
  await flush();
}

async function release() {
  fireEvent.pointerUp(screen.getByRole("button", { name: /recording|hold to talk/i }));
  await flush();
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("words shown while the person is still holding", () => {
  it("shows them after the draft, then leaves exactly one final copy", async () => {
    const voice = rig();
    const { button } = await mount(voice.source);
    type("Note  ");
    box().setSelectionRange(2, 2);
    await press(button);
    await voice.hear("hello");
    expect(box()).toHaveValue("Note hello");
    await voice.hear("hello world");
    expect(box()).toHaveValue("Note hello world");
    expect(box().selectionStart).toBe(2);
    await release();
    await voice.finish("Hello world.");
    expect(box()).toHaveValue("Note Hello world.");
  });

  it("works for a Space hold over a selection, and for two holds in a row", async () => {
    let previews = 0;
    const source = fakeSource({ createCapture: () => fakeCapture({
      start: async (options) => { previews += 1; setTimeout(() => options?.onPreview?.("live " + previews), 0); },
      stopAndTranscribe: async () => transcript("final " + previews),
    }) });
    await mount(source);
    type("abc");
    for (const expected of ["abc final 1", "abc final 1 final 2"]) {
      box().setSelectionRange(0, 2);
      await act(() => performSpaceHold({ textarea: box() }, { holdMs: 450 }));
      await flush();
      expect(box()).toHaveValue(expected);
    }
  });

  it("does not bring back text deleted during a hold that showed nothing", async () => {
    const voice = rig();
    const { button } = await mount(voice.source);
    type("old draft");
    await press(button);
    type("");
    await release();
    await voice.finish("spoken");
    expect(box()).toHaveValue("spoken");
  });

  it.each([
    ["keeps the words as text when transcription fails", "fail", "draft heard"],
    ["keeps the words when the final result is empty", "empty", "draft heard"],
    ["removes them when the hold is cancelled", "cancel", "draft"],
  ])("%s", async (_name, ending, expected) => {
    const voice = rig();
    const { button } = await mount(voice.source);
    type("draft");
    await press(button);
    await voice.hear("heard");
    if (ending === "cancel") fireEvent.pointerCancel(button);
    else await release();
    if (ending === "fail") await voice.fail();
    if (ending === "empty") await voice.finish("");
    await flush();
    expect(box()).toHaveValue(expected);
  });

  it.each([
    ["typed after the preview", "Note hello there", "Note there Hello world"],
    ["typed before the preview", "My Note hello", "My Note hello world"],
    ["changed a previewed word", "Note hallo there", "Note hallo there world"],
    ["extended a previewed word", "Note hello therex", "Note hello therex world"],
    ["deleted the preview", "Note", "Note Hello there world"],
  ])("never overwrites a person who %s", async (name, edited, expected) => {
    const voice = rig();
    const { button } = await mount(voice.source);
    type("Note");
    await press(button);
    const shown = name === "typed after the preview" || name === "typed before the preview" ? "hello" : "hello there";
    await voice.hear(shown);
    type(edited);
    await voice.hear(shown + " again");
    expect(box()).toHaveValue(edited);
    await release();
    await voice.finish(shown === "hello" ? "Hello world" : "Hello there world");
    expect(box()).toHaveValue(expected);
  });

  it("delivers the transcript once into a composer the person sent during the hold", async () => {
    const voice = rig();
    const { button } = await mount(voice.source);
    await press(button);
    await voice.hear("hello");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await voice.hear("hello again");
    expect(box()).toHaveValue("");
    await release();
    await voice.finish("hello again");
    expect(box()).toHaveValue("hello again");
  });

  it("follows a replaced textarea", async () => {
    const voice = rig();
    const { view, button } = await mount(voice.source);
    type("draft");
    await press(button);
    await voice.hear("one");
    view.rerender(<Composer source={voice.source} generation={1} />);
    await voice.hear("one two");
    expect(box()).toHaveValue("draft one two");
    await release();
    await voice.finish("one two");
    expect(box()).toHaveValue("draft one two");
  });

  it("removes the preview when the mic unmounts during a hold", async () => {
    const voice = rig();
    const { view, button } = await mount(voice.source);
    type("draft");
    await press(button);
    await voice.hear("one");
    view.rerender(<Composer source={voice.source} mic={false} />);
    await flush();
    expect(box()).toHaveValue("draft");
  });
});
