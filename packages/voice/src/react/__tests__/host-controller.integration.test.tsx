// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeVoiceSource, performSpaceHold } from "../../testing/index.js";
import type { VoiceInputSource } from "../../index.js";
import { createComposerPreview, PushToTalkMicButton, usePushToTalk, type PushToTalkController } from "../index.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function countingSource() {
  const fake = createFakeVoiceSource({ transcript: "shared words", previews: ["shared"] });
  const captures: Array<{ cancel: ReturnType<typeof vi.fn> }> = [];
  const source: VoiceInputSource = {
    isAvailable: fake.isAvailable,
    createCapture: () => {
      const capture = fake.createCapture();
      const cancel = vi.fn(() => capture.cancel());
      captures.push({ cancel });
      return { ...capture, cancel };
    },
  };
  return { source, captures };
}

/** A host that owns the recording and can also drive it itself. */
function Host({ source, onTranscript, showButton, expose }: {
  source: VoiceInputSource; onTranscript: (text: string) => void; showButton: boolean;
  expose: (controller: PushToTalkController) => void;
}) {
  const controller = usePushToTalk({ source, onTranscript }, {
    createPreview: () => createComposerPreview(() => document.querySelector("textarea")),
  });
  expose(controller);
  return (
    <div className="jini-composer">
      <textarea className="jini-composer-input" />
      {showButton ? <PushToTalkMicButton source={source} onTranscript={onTranscript} controller={controller} /> : null}
    </div>
  );
}

async function mount() {
  vi.useFakeTimers();
  const fake = countingSource();
  const onTranscript = vi.fn();
  let controller!: PushToTalkController;
  const props = { source: fake.source, onTranscript, expose: (next: PushToTalkController) => { controller = next; } };
  const view = render(<Host {...props} showButton />);
  const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
  await tick();
  return { ...fake, onTranscript, tick, controller: () => controller, hide: () => view.rerender(<Host {...props} showButton={false} />) };
}

describe("a host-owned controller on the mic button", () => {
  it("records once, whether the button, Space or the host starts and ends the hold", async () => {
    const { captures, onTranscript, tick, controller } = await mount();
    const button = screen.getByRole("button");
    fireEvent.pointerDown(button, { button: 0, isPrimary: true, pointerId: 1 });
    await tick(10);
    expect(controller().indicator.isRecording).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("shared");
    // The host's own start is the same recording, so it is refused.
    expect(controller().startHold()).toBe(false);
    fireEvent.pointerUp(button, { isPrimary: true, pointerId: 1 });
    await tick();
    expect(captures).toHaveLength(1);
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("shared words");

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    await act(() => performSpaceHold({ textarea }, { wait: (ms) => vi.advanceTimersByTimeAsync(ms) }));
    await tick();
    expect(captures).toHaveLength(2);
    expect(onTranscript).toHaveBeenCalledTimes(2);
  });

  it("is not disposed of when the button goes away", async () => {
    const { captures, onTranscript, tick, controller, hide } = await mount();
    act(() => { controller().startHold({ trigger: "host" }); });
    await tick(10);
    hide();
    expect(controller().indicator.isRecording).toBe(true);
    expect(captures[0]!.cancel).not.toHaveBeenCalled();
    act(() => controller().endHold({ trigger: "host" }));
    await tick();
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("shared words");
  });
});

it.each([",", "!", "…", "。"])("preserves typed %s without repeating the preview", punctuation => {
  const field = document.createElement("textarea");
  document.body.append(field);
  try {
    const preview = createComposerPreview(() => field);
    preview.show("Hello");
    field.value += punctuation;
    expect(preview.settle("Hello new words!")).toBe("new words!");
    expect(field.value).toBe("Hello" + punctuation);
  } finally {
    field.remove();
  }
});

it("keeps the person's quotation marks around a previewed word", () => {
  const field = document.createElement("textarea");
  const preview = createComposerPreview(() => field);
  preview.show("Hello");
  field.value = "“Hello!”";
  expect(preview.settle("Hello new words!")).toBe("new words!");
  expect(field.value).toBe("“Hello!”");
});
