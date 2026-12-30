// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PushToTalkMicButton } from "../../react/PushToTalkMicButton.js";
import { createFakeVoiceSource, performSpaceHold } from "../index.js";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Composer({ source }: { source: ReturnType<typeof createFakeVoiceSource> }) {
  const [draft, setDraft] = useState("note:");
  return (
    <div className="jini-composer">
      <PushToTalkMicButton source={source} onTranscript={(text) => setDraft((old) => `${old} ${text}`)} />
      <textarea className="jini-composer-input" value={draft} onChange={(event) => setDraft(event.target.value)} />
    </div>
  );
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("voice testing helpers", () => {
  it("dictates through a real-shaped Space hold, keeping the draft", async () => {
    render(<Composer source={createFakeVoiceSource({ transcript: "hello", openDelayMs: 40 })} />);
    await wait(0);
    await performSpaceHold({ textarea: screen.getByRole("textbox") as HTMLTextAreaElement }, { wait });
    await wait(0);
    expect(screen.getByRole("textbox")).toHaveProperty("value", "note: hello");
  });

  it("shows scripted previews in the composer while the key is down", async () => {
    render(<Composer source={createFakeVoiceSource({ previews: ["he", "hello"], transcript: "Hello." })} />);
    await wait(0);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const seen: string[] = [];
    await performSpaceHold({ textarea }, { wait: async (ms) => { await wait(ms); seen.push(textarea.value); } });
    await wait(0);
    expect(seen).toContain("note: hello");
    expect(textarea).toHaveProperty("value", "note: Hello.");
  });

  it("can fail with a chosen code, or never open", async () => {
    await expect(createFakeVoiceSource({ failWith: "microphone-access-denied" }).createCapture().start())
      .rejects.toMatchObject({ code: "microphone-access-denied" });
    const opened = vi.fn();
    void createFakeVoiceSource({ neverOpens: true }).createCapture().start().then(opened);
    await wait(60_000);
    expect(opened).not.toHaveBeenCalled();
  });

  it("is imported by no production source", () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const production = (readdirSync(src, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !file.includes("__tests__") && !file.startsWith(`testing${path.sep}`));
    expect(production.length).toBeGreaterThan(20);
    expect(production.filter((file) => /from "[^"]*testing[/"]/.test(readFileSync(path.join(src, file), "utf8")))).toEqual([]);
  });
});
