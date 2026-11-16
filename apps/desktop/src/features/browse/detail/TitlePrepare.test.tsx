import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AiTitleJob } from "@/types";
import { TitlePrepare } from "./TitlePrepare";
import { describeJob } from "./titleJobText";
import { jobFor, mergeJob, reconcile, type TitleJobTarget } from "./useTitleJob";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (e: { payload: unknown }) => void) => {
    mocks.handlers.set(event, handler);
    return () => mocks.handlers.delete(event);
  }),
}));

const film: TitleJobTarget = { profileId: "p", mediaKind: "vod", mediaId: 7, audioTrack: null };

function job(overrides: Partial<AiTitleJob>): AiTitleJob {
  return {
    jobId: 1,
    profileId: "p",
    mediaKind: "vod",
    mediaId: 7,
    audioTrack: null,
    services: ["transcribe"],
    targetLang: null,
    state: "queued",
    stage: null,
    coveredSec: null,
    durationSec: null,
    translatedLines: null,
    totalLines: null,
    waitReason: null,
    error: null,
    ...overrides,
  };
}

let stored: AiTitleJob[] = [];
beforeEach(() => {
  stored = [];
  mocks.handlers.clear();
  mocks.invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "ai_title_jobs_list") return stored;
    if (command === "ai_title_job_submit") return { jobId: 3, existing: false };
    if (command === "ai_title_job_cancel") return true;
    return undefined;
  });
});
afterEach(cleanup);

function renderPrepare(target: TitleJobTarget | null = film) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TitlePrepare target={target} />
    </QueryClientProvider>
  );
}

const emit = (payload: AiTitleJob) =>
  act(() => mocks.handlers.get("ai:title:progress")?.({ payload }));

it("queues captions and a translation for the chosen audio track", async () => {
  const user = userEvent.setup();
  renderPrepare({ ...film, audioTrack: { index: 1, language: "fre" } });
  await user.click(await screen.findByRole("button", { name: "Prepare captions" }));
  await user.click(screen.getByRole("menuitem", { name: "Captions + Arabic" }));
  expect(mocks.invoke).toHaveBeenCalledWith("ai_title_job_submit", {
    profileId: "p",
    mediaKind: "vod",
    mediaId: 7,
    audioTrackIndex: 1,
    trackLang: "fre",
    services: ["translate"],
    targetLang: "ar",
  });
});

it("follows progress events and cancels a running job", async () => {
  const user = userEvent.setup();
  renderPrepare();
  await screen.findByRole("button", { name: "Prepare captions" });
  await waitFor(() => expect(mocks.handlers.has("ai:title:progress")).toBe(true));

  emit(job({ state: "running", stage: "transcribe", coveredSec: 2040, durationSec: 5520 }));
  expect(await screen.findByText("Transcribing · 34 of 92 min")).toBeInTheDocument();
  // While it runs, the only action is to stop it.
  expect(screen.queryByRole("button", { name: "Prepare captions" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(mocks.invoke).toHaveBeenCalledWith("ai_title_job_cancel", { profileId: "p", jobId: 1 });

  emit(job({ state: "cancelled" }));
  expect(await screen.findByRole("button", { name: "Prepare captions" })).toBeInTheDocument();
  expect(screen.queryByTestId("title-job-status")).not.toBeInTheDocument();
});

it("ignores other titles, tracks and profiles", async () => {
  renderPrepare();
  await screen.findByRole("button", { name: "Prepare captions" });
  await waitFor(() => expect(mocks.handlers.has("ai:title:progress")).toBe(true));
  emit(job({ mediaId: 8, state: "running", stage: "transcribe" }));
  emit(job({ jobId: 2, audioTrack: 1, state: "running", stage: "transcribe" }));
  emit(job({ jobId: 4, profileId: "q", state: "running", stage: "transcribe" }));
  expect(screen.queryByTestId("title-job-status")).not.toBeInTheDocument();
});

it("shows a stored result and a failure with its reason", async () => {
  stored = [job({ state: "done", services: ["translate"], targetLang: "fr" })];
  renderPrepare();
  expect(await screen.findByText("Captions and French translation ready")).toBeInTheDocument();
  // A finished job can be followed by another (another language).
  expect(screen.getByRole("button", { name: "Prepare captions" })).toBeInTheDocument();

  emit(job({ jobId: 5, state: "failed", error: "Download the speech model first" }));
  expect(
    await screen.findByText("Couldn't prepare captions: Download the speech model first")
  ).toBeInTheDocument();
});

it("shows nothing for live or unresolved titles", () => {
  const { container } = renderPrepare(null);
  expect(container).toBeEmptyDOMElement();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it("describes each stage with its progress", () => {
  expect(describeJob(job({ state: "queued" }))).toMatchObject({
    text: "Waiting to start",
    progress: null,
  });
  expect(describeJob(job({ state: "running" })).text).toBe("Starting");
  expect(
    describeJob(job({ state: "running", stage: "transcribe", coveredSec: 600, durationSec: null }))
      .text
  ).toBe("Transcribing · 10 min done");
  const translating = describeJob(
    job({
      state: "running",
      stage: "translate",
      targetLang: "fr",
      translatedLines: 610,
      totalLines: 1480,
    })
  );
  expect(translating.text).toBe("Translating to French · 610 of 1,480 lines");
  expect(translating.progress).toBeCloseTo(610 / 1480);
  expect(describeJob(job({ state: "done" })).text).toBe("Captions ready");
});

it("keeps the newest job per title and track", () => {
  const list = mergeJob(mergeJob([job({ jobId: 1 })], job({ jobId: 3 })), job({ jobId: 2 }));
  expect(list.map((j) => j.jobId)).toEqual([3, 2, 1]);
  const updated = mergeJob(list, job({ jobId: 2, state: "done" }));
  expect(updated.map((j) => [j.jobId, j.state])).toEqual([
    [3, "queued"],
    [2, "done"],
    [1, "queued"],
  ]);
  expect(jobFor(updated, film)?.jobId).toBe(3);
  expect(jobFor(updated, { ...film, audioTrack: { index: 1, language: null } })).toBeUndefined();
});

it("announces state changes, not each progress step", async () => {
  renderPrepare();
  await screen.findByRole("button", { name: "Prepare captions" });
  await waitFor(() => expect(mocks.handlers.has("ai:title:progress")).toBe(true));
  emit(job({ state: "running", stage: "transcribe", coveredSec: 60, durationSec: 5520 }));
  expect(await screen.findByRole("status")).toHaveTextContent("Preparing captions");
  emit(job({ state: "running", stage: "transcribe", coveredSec: 1200, durationSec: 5520 }));
  expect(screen.getByRole("status")).toHaveTextContent(/^Preparing captions$/);
  emit(job({ state: "done" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Captions ready");
});

it("keeps keyboard focus in the row when a job starts and ends", async () => {
  const user = userEvent.setup();
  renderPrepare();
  await user.click(await screen.findByRole("button", { name: "Prepare captions" }));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(mocks.handlers.has("ai:title:progress")).toBe(true));
  emit(job({ jobId: 3, state: "queued" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
  emit(job({ jobId: 3, state: "done" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Prepare captions" })).toHaveFocus()
  );
});

it("drops a submit error when the page moves to another title", async () => {
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ai_title_jobs_list") return [];
    if (command === "ai_title_job_submit") throw { kind: "Internal", message: "Queue unavailable" };
    return undefined;
  });
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (target: TitleJobTarget) => (
    <QueryClientProvider client={client}>
      <TitlePrepare target={target} />
    </QueryClientProvider>
  );
  const { rerender } = render(view(film));
  await user.click(await screen.findByRole("button", { name: "Prepare captions" }));
  await user.click(screen.getByRole("menuitem", { name: "Captions only" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Queue unavailable");
  rerender(view({ ...film, mediaId: 8 }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});

it("treats no audio track as the default one and skips cancelled jobs", () => {
  const jobs = [
    job({ jobId: 3, state: "cancelled" }),
    job({ jobId: 2, audioTrack: 0, state: "done" }),
  ];
  expect(jobFor(jobs, film)?.jobId).toBe(2);
  expect(jobFor(jobs, { ...film, audioTrack: { index: 0, language: "en" } })?.jobId).toBe(2);
});

it("keeps a finished job over an older list read", () => {
  const cached = [job({ jobId: 1, state: "cancelled" }), job({ jobId: 2, state: "running" })];
  const fetched = [job({ jobId: 1, state: "running" }), job({ jobId: 2, state: "done" })];
  expect(reconcile(cached, fetched).map((j) => j.state)).toEqual(["cancelled", "done"]);
});

it("says why a job is paused and keeps its progress", async () => {
  renderPrepare();
  await screen.findByRole("button", { name: "Prepare captions" });
  await waitFor(() => expect(mocks.handlers.has("ai:title:progress")).toBe(true));
  emit(
    job({
      state: "waiting",
      waitReason: "playback",
      stage: "transcribe",
      coveredSec: 2040,
      durationSec: 5520,
    })
  );
  expect(
    await screen.findByText("Paused while something plays · 34 of 92 min")
  ).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Captions paused");
  // Still stoppable while paused.
  expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();

  const translating = describeJob(
    job({
      state: "waiting",
      waitReason: "memory",
      stage: "translate",
      translatedLines: 5,
      totalLines: 10,
    })
  );
  expect(translating).toMatchObject({
    text: "Paused while memory is low · 5 of 10 lines",
    progress: 0.5,
    tone: "paused",
  });
  expect(describeJob(job({ state: "waiting", waitReason: "busy" })).text).toBe(
    "Paused for other work"
  );
});
