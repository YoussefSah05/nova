import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { AiJobEvent } from "@/types/generated/AiJobEvent";
import type { CaptionCue } from "@/types/generated/CaptionCue";
import type { SourceCaptionsState } from "./useSourceCaptions";
import { useTranslatedCaptions } from "./useTranslatedCaptions";

vi.mock("@tauri-apps/api/core", () => {
  class Channel<T> {
    onmessage: (message: T) => void = () => undefined;
  }
  return { invoke: vi.fn(), Channel };
});
const mockInvoke = vi.mocked(invoke);

interface FakeChannel {
  onmessage: (message: AiJobEvent) => void;
}

const source: SourceCaptionsState = {
  sessionId: "session",
  transcriptId: 7,
  status: "streaming",
  language: "en",
  modelPct: null,
  error: null,
  downloadModel: vi.fn(),
  retry: vi.fn(),
  cues: [{ segmentId: 1, start: 0, end: 1, text: "Hello" }],
};
const cue: CaptionCue = { segmentId: 1, start: 0, end: 1, text: "Bonjour" };
const playhead = () => 42;

/// Every submitted job: its arguments and channel. Submits answer with
/// `job-1`, `job-2`, ... unless `submitResults` says otherwise.
let jobs: { args: Record<string, unknown>; channel: FakeChannel }[];
let submitResults: (() => Promise<unknown>)[];

function calls(command: string) {
  return mockInvoke.mock.calls.filter(([c]) => c === command);
}

beforeEach(() => {
  vi.useFakeTimers();
  jobs = [];
  submitResults = [];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (command, args) => {
    if (command === "ai_job_submit") {
      const a = args as Record<string, unknown>;
      jobs.push({ args: a, channel: a.output as FakeChannel });
      const next = submitResults.shift();
      return next ? next() : { jobId: `job-${jobs.length}` };
    }
    return undefined;
  });
});
afterEach(() => vi.useRealTimers());

describe("translated captions from the translation stage", () => {
  it("submits a translate job for the caption session and shows what the stage sends", async () => {
    const { result } = renderHook(() => useTranslatedCaptions("p", source, true, "fr", playhead));
    await act(async () => {});
    expect(jobs).toHaveLength(1);
    expect(jobs[0].args).toMatchObject({
      profileId: "p",
      sessionId: "session",
      services: ["translate"],
      targetLang: "fr",
    });
    expect(result.current.note).toBe("Preparing translation…");
    await act(async () => {
      jobs[0].channel.onmessage({ kind: "translated", targetLang: "fr", cues: [cue] });
    });
    expect(result.current.cues).toEqual([cue]);
    expect(result.current.note).toBeNull();
  });

  it("follows the playhead closely while translating", async () => {
    renderHook(() => useTranslatedCaptions("p", source, true, "fr", playhead));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(calls("set_caption_playhead")).toHaveLength(3);
    expect(calls("set_caption_playhead")[0][1]).toEqual({ sec: 42 });
  });

  it("clears old target text, cancels the old job and ignores its late messages", async () => {
    const { result, rerender } = renderHook(
      ({ target }) => useTranslatedCaptions("p", source, true, target, playhead),
      { initialProps: { target: "fr" } }
    );
    await act(async () => {});
    rerender({ target: "ar" });
    expect(result.current.cues).toEqual([]);
    await act(async () => {});
    expect(calls("ai_job_cancel")[0][1]).toEqual({ jobId: "job-1" });
    await act(async () => {
      jobs[1].channel.onmessage({
        kind: "translated",
        targetLang: "ar",
        cues: [{ ...cue, text: "مرحبا" }],
      });
      jobs[0].channel.onmessage({ kind: "translated", targetLang: "fr", cues: [cue] });
    });
    expect(result.current.cues[0].text).toBe("مرحبا");
  });

  it("keeps a safe failure note and starts again only when asked", async () => {
    const { result } = renderHook(() => useTranslatedCaptions("p", source, true, "fr", playhead));
    await act(async () => {});
    await act(async () => {
      jobs[0].channel.onmessage({
        kind: "failed",
        note: "Translation model unavailable; source captions remain available",
      });
    });
    expect(result.current.failed).toBe(true);
    expect(result.current.note).toContain("source captions remain available");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(jobs).toHaveLength(1);
    await act(async () => {
      result.current.retry();
    });
    expect(jobs).toHaveLength(2);
    expect(result.current.failed).toBe(false);
  });

  it("clears a failure when the stage recovers on its own", async () => {
    const { result } = renderHook(() => useTranslatedCaptions("p", source, true, "fr", playhead));
    await act(async () => {});
    await act(async () => {
      jobs[0].channel.onmessage({ kind: "failed", note: "Translation model is busy" });
    });
    expect(result.current.failed).toBe(true);
    await act(async () => {
      jobs[0].channel.onmessage({ kind: "translated", targetLang: "fr", cues: [cue] });
    });
    expect(result.current.failed).toBe(false);
    expect(result.current.note).toBeNull();
    expect(result.current.cues).toEqual([cue]);
  });

  it("retries a submit while the caption session changes hands", async () => {
    submitResults.push(() =>
      Promise.reject({ kind: "Conflict", message: "Caption session changed" })
    );
    const { result } = renderHook(() => useTranslatedCaptions("p", source, true, "fr", playhead));
    await act(async () => {});
    expect(result.current.failed).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(jobs).toHaveLength(2);
  });

  it("reports a submit that fails for good", async () => {
    submitResults.push(() =>
      Promise.reject({ kind: "InvalidInput", message: "Choose English, French or Arabic" })
    );
    const { result } = renderHook(() => useTranslatedCaptions("p", source, true, "xx", playhead));
    await act(async () => {});
    expect(result.current.failed).toBe(true);
    expect(result.current.note).toBe("Choose English, French or Arabic");
  });

  it("turning translation off cancels the job and drops what arrives after", async () => {
    const { result, rerender } = renderHook(
      ({ active }) => useTranslatedCaptions("p", source, active, "fr", playhead),
      { initialProps: { active: true } }
    );
    await act(async () => {});
    rerender({ active: false });
    expect(calls("ai_job_cancel")[0][1]).toEqual({ jobId: "job-1" });
    await act(async () => {
      jobs[0].channel.onmessage({ kind: "translated", targetLang: "fr", cues: [cue] });
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.cues).toEqual([]);
    expect(calls("set_caption_playhead")).toHaveLength(0);
  });

  it("cancels a job whose submit answers after translation was turned off", async () => {
    let answer!: (value: unknown) => void;
    submitResults.push(() => new Promise((resolve) => (answer = resolve)));
    const { rerender } = renderHook(
      ({ active }) => useTranslatedCaptions("p", source, active, "fr", playhead),
      { initialProps: { active: true } }
    );
    await act(async () => {});
    rerender({ active: false });
    await act(async () => {
      answer({ jobId: "late" });
    });
    expect(calls("ai_job_cancel")[0][1]).toEqual({ jobId: "late" });
  });

  it("waits for a transcript before starting", async () => {
    renderHook(() =>
      useTranslatedCaptions("p", { ...source, transcriptId: null }, true, "fr", playhead)
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});
