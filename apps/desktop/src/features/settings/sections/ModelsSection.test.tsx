import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { ModelsSection } from "./ModelsSection";
import { ConfirmProvider } from "@/components/ConfirmProvider";
import type { CatalogModel } from "@/types/generated/CatalogModel";
import type { DownloadItem } from "@/types/generated/DownloadItem";
import type { DownloadQueueSnapshot } from "@/types/generated/DownloadQueueSnapshot";
import type { DubSetupStatus } from "@/types/generated/DubSetupStatus";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

function model(
  over: Partial<CatalogModel> & Pick<CatalogModel, "id" | "group" | "name">
): CatalogModel {
  return {
    role: "Does something",
    sizeBytes: 100 * MB,
    onDiskBytes: 0,
    licence: "Apache-2.0",
    nonCommercial: false,
    gated: false,
    location: "mac",
    availability: "missing",
    downloadable: true,
    removable: false,
    required: false,
    residentBytes: null,
    activity: null,
    enabled: null,
    needs: [],
    includes: [],
    notes: [],
    ...over,
  };
}

function item(
  over: Partial<DownloadItem> & Pick<DownloadItem, "id" | "name" | "state">
): DownloadItem {
  return {
    downloadedBytes: 0,
    totalBytes: null,
    bytesPerSec: null,
    etaSec: null,
    detail: null,
    error: null,
    gatedUrl: null,
    cancellable: true,
    ...over,
  };
}

let catalog: CatalogModel[] = [];
let queue: DownloadItem[] = [];
let dub: DubSetupStatus;
let catalogFails = false;
const handlers = new Map<string, Set<(event: { payload: unknown }) => void>>();
const MB = 1024 * 1024;

function emitQueue(items: DownloadItem[]) {
  queue = items;
  act(() => {
    for (const handler of handlers.get("models:queue") ?? [])
      handler({ payload: { items } satisfies DownloadQueueSnapshot });
  });
}

function client() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function mount(qc = client()) {
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <ModelsSection />
      </ConfirmProvider>
    </QueryClientProvider>
  );
}

function dubStatus(over: Partial<DubSetupStatus> = {}): DubSetupStatus {
  return {
    state: "notInstalled",
    root: null,
    source: null,
    managed: false,
    volume: null,
    freeBytes: null,
    warm: false,
    parts: [],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  handlers.clear();
  catalogFails = false;
  queue = [];
  dub = dubStatus();
  catalog = [
    model({
      id: "large-v3-turbo-q5_0",
      group: "captions",
      name: "Whisper large-v3 turbo",
      sizeBytes: null,
    }),
    model({
      id: "silero-vad-v5",
      group: "captions",
      name: "Silero voice detection",
      sizeBytes: 2 * MB,
      licence: "MIT",
    }),
    model({
      id: "opus-mt-en-fr",
      group: "translation",
      name: "English → French",
      sizeBytes: 300 * MB,
    }),
    model({
      id: "opus-mt-fr-en",
      group: "translation",
      name: "French → English",
      availability: "available",
      downloadable: false,
      removable: true,
      onDiskBytes: 300 * MB,
      activity: "loaded",
      enabled: true,
      residentBytes: 400 * MB,
    }),
    model({
      id: "dub:core",
      group: "dub",
      name: "Core",
      location: "dubFolder",
      required: true,
      gated: true,
      sizeBytes: 3_000_000_000,
    }),
    model({
      id: "dub:voice-en",
      group: "dub",
      name: "English voice",
      location: "dubFolder",
      sizeBytes: 4_500_000_000,
      needs: ["dub:core"],
    }),
    model({
      id: "multilingual-e5-small",
      group: "catalog",
      name: "Multilingual E5 small",
      sizeBytes: null,
    }),
  ];
  mocks.listen.mockImplementation(async (event: string, cb: (e: { payload: unknown }) => void) => {
    const set = handlers.get(event) ?? new Set();
    set.add(cb);
    handlers.set(event, set);
    return () => set.delete(cb);
  });
  mocks.invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case "list_model_catalog":
        if (catalogFails) throw new Error("boom");
        return catalog;
      case "model_download_queue":
        return { items: queue };
      case "dub_setup_status":
        return dub;
      case "list_external_model_libraries":
        return [];
      case "model_runtime_status":
        return {
          activeJobs: 0,
          queuedJobs: 0,
          loadedModels: 1,
          estimatedResidentBytes: 400 * MB,
          unknownResidentModels: 0,
          suspendedWork: 0,
        };
      default:
        return null;
    }
  });
});

const calls = (command: string) => mocks.invoke.mock.calls.filter(([c]) => c === command);

it("lists every model by feature and downloads nothing on open", async () => {
  mount();
  for (const title of ["Captions", "Translation", "AI dub", "Search and catalog"])
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  const installed = screen.getByRole("group", { name: "French → English" });
  expect(within(installed).getByText(/Installed · Loaded in memory/)).toBeInTheDocument();
  expect(within(installed).getByText(/about 400 MB in memory/)).toBeInTheDocument();
  expect(calls("enqueue_model_downloads")).toHaveLength(0);
});

it("downloads only the picked models, with their total size", async () => {
  const user = userEvent.setup();
  mount();
  await user.click(await screen.findByRole("checkbox", { name: "Select Silero voice detection" }));
  await user.click(screen.getByRole("checkbox", { name: "Select English → French" }));
  const bar = screen.getByRole("region", { name: "Selected models" });
  expect(within(bar).getByText(/2 selected · 302 MB/)).toBeInTheDocument();
  await user.click(within(bar).getByRole("button", { name: /Download 2 models/ }));
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith("enqueue_model_downloads", {
      ids: ["silero-vad-v5", "opus-mt-en-fr"],
      dubParent: null,
    })
  );
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Selected models" })).not.toBeInTheDocument()
  );
});

it("brings the dub core with a voice and asks where to put the dub", async () => {
  const user = userEvent.setup();
  const base = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation(async (command: string, args?: unknown) =>
    command === "choose_dub_folder" ? "/Volumes/nova-dub" : base(command, args)
  );
  mount();
  await user.click(await screen.findByRole("checkbox", { name: "Select English voice" }));
  expect(screen.getByRole("checkbox", { name: "Select Core" })).toHaveAttribute(
    "aria-checked",
    "true"
  );
  await user.click(screen.getByRole("button", { name: /Download 2 models/ }));
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith("enqueue_model_downloads", {
      ids: ["dub:core", "dub:voice-en"],
      dubParent: "/Volumes/nova-dub",
    })
  );
  expect(mocks.invoke).toHaveBeenCalledWith("choose_dub_folder", { purpose: "install" });
});

it("does not queue the dub when the folder picker is cancelled", async () => {
  const user = userEvent.setup();
  mount();
  const row = await screen.findByRole("group", { name: "Core" });
  await user.click(within(row).getByRole("button", { name: /Download/ }));
  await waitFor(() => expect(calls("choose_dub_folder")).toHaveLength(1));
  expect(calls("enqueue_model_downloads")).toHaveLength(0);
});

it("follows each download with its progress, speed and time left, and cancels it", async () => {
  const user = userEvent.setup();
  mount();
  await screen.findByRole("heading", { name: "Translation" });
  emitQueue([
    item({
      id: "opus-mt-en-fr",
      name: "English → French",
      state: "downloading",
      downloadedBytes: 150 * MB,
      totalBytes: 300 * MB,
      bytesPerSec: 12 * MB,
      etaSec: 12.5,
      detail: "model.bin",
    }),
    item({ id: "silero-vad-v5", name: "Silero voice detection", state: "queued" }),
  ]);
  const row = screen.getByRole("group", { name: "English → French" });
  expect(await within(row).findByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  expect(
    within(row).getByText(/50% · 150 MB of 300 MB · 12 MB\/s · 13 s left · model\.bin/)
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole("group", { name: "Silero voice detection" })).getByText(
      "Waiting in the queue"
    )
  ).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Downloads" })).toHaveTextContent(/Downloading 1 of 2/);
  await user.click(within(row).getByRole("button", { name: /Cancel/ }));
  expect(mocks.invoke).toHaveBeenCalledWith("cancel_model_download", { id: "opus-mt-en-fr" });
});

it("resumes a stopped download and retries a failed one", async () => {
  const user = userEvent.setup();
  mount();
  await screen.findByRole("heading", { name: "Translation" });
  emitQueue([
    item({
      id: "opus-mt-en-fr",
      name: "English → French",
      state: "cancelled",
      downloadedBytes: 90 * MB,
      totalBytes: 300 * MB,
    }),
    item({
      id: "silero-vad-v5",
      name: "Silero voice detection",
      state: "failed",
      error: "Network unreachable",
    }),
  ]);
  const stopped = screen.getByRole("group", { name: "English → French" });
  expect(
    await within(stopped).findByText(/Stopped at 30% · resuming keeps what is downloaded/)
  ).toBeInTheDocument();
  await user.click(within(stopped).getByRole("button", { name: "Resume" }));
  expect(mocks.invoke).toHaveBeenCalledWith("enqueue_model_downloads", {
    ids: ["opus-mt-en-fr"],
    dubParent: null,
  });
  const failed = screen.getByRole("group", { name: "Silero voice detection" });
  expect(within(failed).getByText("Network unreachable")).toBeInTheDocument();
  await user.click(within(failed).getByRole("button", { name: "Retry" }));
  expect(mocks.invoke).toHaveBeenCalledWith("enqueue_model_downloads", {
    ids: ["silero-vad-v5"],
    dubParent: null,
  });
});

it("asks for a Hugging Face token when a gated model fails, then continues", async () => {
  const user = userEvent.setup();
  dub = dubStatus({ root: "/Volumes/nova-dub/Nova AI Dub", source: "chosen", managed: true });
  mount();
  await screen.findByRole("heading", { name: "AI dub" });
  emitQueue([
    item({
      id: "dub:core",
      name: "AI dub · Core",
      state: "failed",
      error: "This model needs a Hugging Face login that accepted its terms",
      gatedUrl: "https://huggingface.co/pyannote/speaker-diarization-community-1",
    }),
  ]);
  const row = screen.getByRole("group", { name: "Core" });
  await user.type(await within(row).findByLabelText("Hugging Face read token"), "hf_abc");
  await user.click(within(row).getByRole("button", { name: "Save token and continue" }));
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith("enqueue_model_downloads", {
      ids: ["dub:core"],
      dubParent: null,
    })
  );
  expect(mocks.invoke).toHaveBeenCalledWith("save_hf_token", { token: "hf_abc" });
});

it("confirms before removing a model, frees its memory and turns it off", async () => {
  const user = userEvent.setup();
  mount();
  const row = await screen.findByRole("group", { name: "French → English" });
  await user.click(within(row).getByRole("button", { name: "Free memory for French → English" }));
  expect(mocks.invoke).toHaveBeenCalledWith("unload_model", { modelId: "opus-mt-fr-en" });
  await user.click(within(row).getByRole("switch", { name: "Disable French → English" }));
  expect(mocks.invoke).toHaveBeenCalledWith("set_model_enabled", {
    modelId: "opus-mt-fr-en",
    enabled: false,
  });
  await user.click(within(row).getByRole("button", { name: /Remove/ }));
  expect(calls("remove_model")).toHaveLength(0);
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith("remove_model", { id: "opus-mt-fr-en" })
  );
});

it("names the drive to connect when the dub folder is unplugged", async () => {
  dub = dubStatus({
    state: "unavailable",
    root: "/Volumes/Lexar/Nova AI Dub",
    source: "chosen",
    managed: true,
    volume: "Lexar",
  });
  catalog = catalog.map((m) =>
    m.group === "dub" ? { ...m, availability: "unavailable", downloadable: false } : m
  );
  mount();
  expect(await screen.findByText("Connect “Lexar”")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Check again/ })).toBeInTheDocument();
  expect(
    within(screen.getByRole("group", { name: "Core" })).queryByRole("button", {
      name: /Download/,
    })
  ).not.toBeInTheDocument();
});

it("offers a retry when the catalog can't be listed", async () => {
  const user = userEvent.setup();
  catalogFails = true;
  mount();
  const retry = await screen.findByRole("button", { name: "Try again" });
  catalogFails = false;
  await user.click(retry);
  expect(await screen.findByRole("heading", { name: "Captions" })).toBeInTheDocument();
});

it("refreshes what is installed, and Search, when a download lands", async () => {
  const qc = client();
  qc.setQueryData(["capability", "semanticSearch"], false);
  mount(qc);
  await screen.findByRole("heading", { name: "Search and catalog" });
  const listed = calls("list_model_catalog").length;
  emitQueue([item({ id: "multilingual-e5-small", name: "Catalog search", state: "done" })]);
  await waitFor(() => expect(calls("list_model_catalog").length).toBeGreaterThan(listed));
  expect(qc.getQueryState(["capability", "semanticSearch"])?.isInvalidated).toBe(true);
});
