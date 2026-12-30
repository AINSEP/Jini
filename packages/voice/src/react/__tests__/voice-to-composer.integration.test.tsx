// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useImperativeHandle, useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PushToTalkMicButton } from "../PushToTalkMicButton.js";
import { useComposerVoiceInput } from "../use-composer-voice-input.hooks.js";
import { SPACE_HOLD_TO_TALK_MS } from "../../core/space-hold-config.js";
import { fakeCapture, fakeSource, transcript as result } from "./fixtures.js";

/**
 * The real ChatPane wiring remains in the host. This structurally compatible composer verifies
 * the shared boundaries without depending on Chat: exact insertion, preserving an existing draft,
 * and no send. Both pointer and hold-space drive one controller. jsdom needs neither a microphone
 * nor a recognizer; the remainder drives real React input events.
 */
interface FakeComposerHandle {
  insertText(text: string): void;
  insertFolder(path: string): void;
}

function VoiceComposerHarness({ onSend, transcript }: { onSend: () => void; transcript: string }) {
  const [draft, setDraft] = useState("");
  const { composerHandle, insertTranscript } = useComposerVoiceInput<FakeComposerHandle>();
  const source = useMemo(() => fakeSource({ createCapture: () =>
    fakeCapture({ stopAndTranscribe: async () => result(transcript) }) }), [transcript]);
  useImperativeHandle(composerHandle, () => ({
    insertText: (text) => setDraft((previous) => previous.trimEnd() ? previous.trimEnd() + " " + text : text),
    insertFolder: (path) => setDraft((previous) => previous + path),
  }), []);
  return (
    <form className="jini-composer" onSubmit={(event) => { event.preventDefault(); onSend(); }}>
      <div className="jini-composer-leading">
        <PushToTalkMicButton source={source} onTranscript={insertTranscript} />
      </div>
      <textarea className="jini-composer-input" value={draft} onChange={(event) => setDraft(event.target.value)} />
    </form>
  );
}

/**
 * The mic button only renders once the availability probe resolves. The trailing {@link flush} is
 * load-bearing, not defensive: `waitFor` can observe the newly rendered button one tick before
 * React flushes the passive effect that binds the hold-space listeners, and a `fireEvent` in that
 * window would silently reach no listener at all.
 */
async function findMicButton(): Promise<HTMLElement> {
  const button = await waitFor(() => screen.getByRole("button", { name: "Hold to talk" }));
  await flush();
  return button;
}

function composerTextarea(): HTMLTextAreaElement {
  return screen.getByRole("textbox") as HTMLTextAreaElement;
}

/** Lets the capture's own promises settle between state transitions. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a released voice hold, against the structural composer", () => {
  it("puts the exact transcript into the draft and does not send it", async () => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="the future of local-first software" />);
    const mic = await findMicButton();

    fireEvent.pointerDown(mic);
    await flush();
    fireEvent.pointerUp(mic);
    await flush();

    expect(composerTextarea()).toHaveValue("the future of local-first software");
    // The whole reason auto-send was rejected: transcription is imperfect and must be editable
    // before it goes anywhere.
    expect(onSend).not.toHaveBeenCalled();
  });

  it.each(["summarise the release notes", "summarise the release notes ", "summarise the release notes\n"])("appends onto the draft %j without destroying it or doubling whitespace", async (draft) => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="and check the deploy log" />);
    const mic = await findMicButton();

    fireEvent.change(composerTextarea(), { target: { value: draft } });

    fireEvent.pointerDown(mic);
    await flush();
    fireEvent.pointerUp(mic);
    await flush();

    expect(composerTextarea()).toHaveValue("summarise the release notes and check the deploy log");
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("holding space in the composer", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the mic and delivers the transcript to the draft on release", async () => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="ship it on friday" />);
    await findMicButton();
    const textarea = composerTextarea();

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(textarea);
    await user.keyboard("[Space>]");
    expect(textarea).toHaveValue(" ");
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS);
    });
    await flush();
    // Recording is genuinely open — the shared indicator, not a log line, says so.
    expect(screen.getByRole("button", { name: "Recording — release to send" })).toBeInTheDocument();

    await user.keyboard("[/Space]");
    await flush();

    expect(textarea).toHaveValue("ship it on friday");
    expect(onSend).not.toHaveBeenCalled();
  });

  it.each(["ControlLeft", "MetaLeft", "AltLeft", "ShiftLeft"])("does not record %s + Space in the structural composer", async (modifier) => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="must not record" />);
    await findMicButton();
    const textarea = composerTextarea();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(textarea);
    await user.keyboard(`[${modifier}>][Space>]`);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2));
    await flush();
    expect(screen.getByRole("button", { name: "Hold to talk" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recording — release to send" })).not.toBeInTheDocument();
    await user.keyboard(`[/Space][/${modifier}]`);
    await flush();
    expect(textarea.value).not.toBe("must not record");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("leaves composing Space events unprevented without opening the microphone", async () => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="must not record" />);
    await findMicButton();
    const textarea = composerTextarea();
    textarea.focus();
    expect(fireEvent.keyDown(textarea, { key: " ", isComposing: true })).toBe(true);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2));
    await flush();
    expect(screen.getByRole("button", { name: "Hold to talk" })).toBeInTheDocument();
    fireEvent.keyUp(textarea, { key: " " });
    await flush();
    expect(textarea).toHaveValue("");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("releases an engaged hold on blur and delivers its transcript to the structural composer", async () => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="released on blur" />);
    await findMicButton();
    const textarea = composerTextarea();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(textarea);
    await user.keyboard("[Space>]");
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    await flush();
    expect(screen.getByRole("button", { name: "Recording — release to send" })).toBeInTheDocument();
    await act(async () => textarea.blur());
    await flush();
    expect(screen.getByRole("button", { name: "Hold to talk" })).toBeInTheDocument();
    expect(textarea).toHaveValue("released on blur");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("leaves a quick tap alone: no recording, and the browser still types the space", async () => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="never spoken" />);
    await findMicButton();
    const textarea = composerTextarea();

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(textarea);
    await user.keyboard("[Space>]");
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS - 50);
    });
    await user.keyboard("[/Space]");
    // Well past the threshold: a disarmed timer must not fire late and open the mic behind the
    // operator's back.
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 3);
    });
    await flush();

    expect(screen.getByRole("button", { name: "Hold to talk" })).toBeInTheDocument();
    expect(textarea).toHaveValue(" ");
  });

  it("suppresses OS key repeat during a hold so no run of spaces is typed", async () => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="one utterance" />);
    await findMicButton();
    const textarea = composerTextarea();

    const user = userEvent.setup({ delay: SPACE_HOLD_TO_TALK_MS + 1, advanceTimers: vi.advanceTimersByTime });
    await user.click(textarea);
    // One held gesture: repeats arrive after the engagement threshold, with insertion defaults.
    await user.keyboard("[Space>3]");
    expect(textarea).toHaveValue("");
    // Every repeat is swallowed after engagement removes the initial insertion.
    const repeats = [
      fireEvent.keyDown(textarea, { key: " ", repeat: true }),
      fireEvent.keyDown(textarea, { key: " ", repeat: true }),
    ];

    expect(repeats).toEqual([false, false]);

    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS);
    });
    await flush();
    // Repeats never restarted the gesture: exactly one recording is open.
    expect(screen.getByRole("button", { name: "Recording — release to send" })).toBeInTheDocument();

    // And a repeat DURING recording is swallowed too.
    expect(fireEvent.keyDown(textarea, { key: " ", repeat: true })).toBe(false);
    expect(textarea).toHaveValue("");

    await user.keyboard("[/Space]");
    await flush();
    expect(textarea).toHaveValue("one utterance");
  });

  it.each(["half a sentence", ""])("dictates onto %j, then again onto the result", async (draft) => {
    const onSend = vi.fn();
    render(<VoiceComposerHarness onSend={onSend} transcript="and more" />);
    await findMicButton();
    const textarea = composerTextarea();
    fireEvent.change(textarea, { target: { value: draft } });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(textarea);

    for (const expected of [`${draft} and more`.trim(), `${draft} and more and more`.trim()]) {
      await user.keyboard("[Space>]");
      act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
      await flush();
      await user.keyboard("[/Space]");
      await flush();
      expect(textarea).toHaveValue(expected);
    }
    expect(onSend).not.toHaveBeenCalled();
  });

  it("types exactly one space for a quick tap in existing text and never records", async () => {
    render(<VoiceComposerHarness onSend={vi.fn()} transcript="never spoken" />);
    await findMicButton();
    const textarea = composerTextarea();
    fireEvent.change(textarea, { target: { value: "half a sentence" } });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(textarea);
    // A tap is still never prevented, whatever the hold later does. As first written:
    // `fireEvent` returns false when a handler called preventDefault: the browser must be left to
    // type this space, since there IS text here the gesture would otherwise be typing over.
    expect(fireEvent.keyDown(textarea, { key: " " })).toBe(true);
    fireEvent.keyUp(textarea, { key: " " });
    await user.keyboard(" ");
    expect(textarea).toHaveValue("half a sentence ");
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 4));
    await flush();
    expect(screen.getByRole("button", { name: "Hold to talk" })).toBeInTheDocument();
    expect(textarea).toHaveValue("half a sentence ");
  });
});

it("does not insert cancelled audio into an existing draft", async () => {
  const onSend = vi.fn();
  render(<VoiceComposerHarness onSend={onSend} transcript="must not insert" />);
  const mic = await findMicButton();
  fireEvent.change(composerTextarea(), { target: { value: "keep the text" } });
  fireEvent.pointerDown(mic);
  await flush();
  expect(screen.getByRole("button", { name: "Recording — release to send" })).toBeInTheDocument();
  fireEvent.pointerCancel(mic);
  await flush();
  expect(composerTextarea()).toHaveValue("keep the text");
  expect(onSend).not.toHaveBeenCalled();
});
