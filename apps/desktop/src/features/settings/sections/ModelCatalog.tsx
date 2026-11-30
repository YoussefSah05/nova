//! Settings → Models: every model Nova can install, grouped by feature. Pick
//! models and download them in one queue (each with its progress, speed and time
//! left, cancellable and resumable), or remove one, free its memory, or turn it
//! off. The AI dub's group also holds its folder (an external drive works).

import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Glyph, type GlyphName } from "@/components/icons";
import { PrimaryAction } from "@/components/controls";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useConfirm } from "@/lib/confirm";
import { cn } from "@/lib/utils";
import type { CatalogModel } from "@/types/generated/CatalogModel";
import type { DownloadItem } from "@/types/generated/DownloadItem";
import type { DubSetupStatus } from "@/types/generated/DubSetupStatus";
import { chooseDubFolder, errorMessage, useDubSetup } from "@/features/dub/useDubSetup";
import {
  catalogKey,
  formatEta,
  formatRate,
  useModelCatalog,
  useModelQueue,
} from "@/features/model-downloads/useModelQueue";
import { formatBytes } from "../format";
import { SettingsCard, SettingsError, TextInput } from "../SettingsUI";

const GROUPS: { id: string; title: string; blurb: string }[] = [
  {
    id: "captions",
    title: "Captions",
    blurb: "Hear the dialogue and time each word. Captions in the original language need Whisper.",
  },
  {
    id: "translation",
    title: "Translation",
    blurb: "One model per direction. Pick only the ones you watch in.",
  },
  {
    id: "dub",
    title: "AI dub",
    blurb:
      "Dubs films and episodes as they play, in the actors’ voices. The core is required; add a voice per language.",
  },
  {
    id: "catalog",
    title: "Search and catalog",
    blurb: "Finds titles by meaning and fills in missing details.",
  },
];

const DUB_CORE = "dub:core";

function isActive(item: DownloadItem | undefined) {
  return item?.state === "queued" || item?.state === "downloading";
}

export function ModelCatalog({ focus }: { focus?: "ai-dub" }) {
  const catalog = useModelCatalog();
  const queue = useModelQueue();
  const dub = useDubSetup();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const dubRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focus === "ai-dub" && catalog.data) scrollWithin(dubRef.current);
  }, [focus, catalog.data]);

  const models = useMemo(() => catalog.data ?? [], [catalog.data]);
  const byId = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);

  // Selection drops models that got installed or queued meanwhile.
  useEffect(() => {
    setSelected((current) => {
      const next = new Set(
        [...current].filter((id) => byId.get(id)?.downloadable && !isActive(queue.byId(id)))
      );
      return next.size === current.size ? current : next;
    });
  }, [byId, queue]);

  function toggle(model: CatalogModel) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(model.id)) {
        next.delete(model.id);
        // Without the core, the parts that need it can't install.
        if (model.id === DUB_CORE)
          for (const m of models) if (m.needs.includes(DUB_CORE)) next.delete(m.id);
      } else {
        next.add(model.id);
        for (const need of model.needs) {
          const required = byId.get(need);
          if (required?.downloadable && !isActive(queue.byId(need))) next.add(need);
        }
      }
      return next;
    });
  }

  async function download(ids: string[]) {
    setError(null);
    let dubParent: string | null = null;
    const needsFolder =
      ids.some((id) => id.startsWith("dub:")) && (!dub.status || dub.status.root === null);
    if (needsFolder) {
      dubParent = await chooseDubFolder("install").catch(() => null);
      if (!dubParent) return;
    }
    try {
      await queue.enqueue.mutateAsync({ ids, dubParent });
      setSelected((current) => new Set([...current].filter((id) => !ids.includes(id))));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const selection = models.filter((m) => selected.has(m.id));
  const selectionBytes = selection.reduce((sum, m) => sum + (m.sizeBytes ?? 0), 0);
  const selectionUnknown = selection.some((m) => m.sizeBytes === null);

  if (catalog.isError)
    return (
      <SettingsError message="Couldn’t list the models." retry={() => void catalog.refetch()} />
    );
  if (catalog.isPending)
    return (
      <div className="flex flex-col gap-6" aria-busy="true">
        {GROUPS.map((g) => (
          <Skeleton key={g.id} className="h-40" />
        ))}
      </div>
    );

  return (
    <div className="flex flex-col gap-6">
      {error && <SettingsError message={error} />}
      {GROUPS.map((group) => {
        const rows = models.filter((m) => m.group === group.id);
        if (rows.length === 0) return null;
        return (
          <div
            key={group.id}
            ref={group.id === "dub" ? dubRef : undefined}
            id={`models-group-${group.id}`}
            className="scroll-mt-6"
          >
            <SettingsCard>
              <GroupHeader title={group.title} blurb={group.blurb} rows={rows} />
              {group.id === "dub" && <DubFolder status={dub.status} />}
              {rows.map((model) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  item={queue.byId(model.id)}
                  selected={selected.has(model.id)}
                  onToggle={() => toggle(model)}
                  onDownload={() => void download([model.id, ...missingNeeds(model)])}
                  onCancel={() => queue.cancel.mutate(model.id)}
                  cancelling={queue.cancel.isPending}
                />
              ))}
            </SettingsCard>
          </div>
        );
      })}
      {selection.length > 0 && (
        <div
          role="region"
          aria-label="Selected models"
          className="sticky bottom-0 z-10 -mx-2 flex flex-wrap items-center justify-between gap-4 bg-gradient-to-t from-[rgb(13_14_20)] from-60% to-transparent px-2 pb-3 pt-10"
        >
          <p className="m-0 text-[13px] text-[var(--nova-muted)]" aria-live="polite">
            <span className="text-[var(--nova-text)]">
              {selection.length} selected · {formatBytes(selectionBytes)}
              {selectionUnknown ? " + size shown as it downloads" : ""}
            </span>
            {selection.some((m) => m.group === "dub") && dub.status?.freeBytes != null && (
              <> · {formatBytes(dub.status.freeBytes)} free in the dub folder</>
            )}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
            <PrimaryAction
              small
              glyph="download"
              disabled={queue.enqueue.isPending}
              onClick={() => void download(selection.map((m) => m.id))}
            >
              Download {selection.length === 1 ? "model" : `${selection.length} models`}
            </PrimaryAction>
          </div>
        </div>
      )}
    </div>
  );

  function missingNeeds(model: CatalogModel): string[] {
    return model.needs.filter((id) => byId.get(id)?.downloadable && !isActive(queue.byId(id)));
  }
}

function GroupHeader({
  title,
  blurb,
  rows,
}: {
  title: string;
  blurb: string;
  rows: CatalogModel[];
}) {
  const installed = rows.filter((m) => m.availability === "available").length;
  const onDisk = rows.reduce((sum, m) => sum + m.onDiskBytes, 0);
  return (
    <header className="border-b border-border py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="m-0 text-sm font-medium text-foreground">{title}</h3>
        <p className="m-0 text-[12px] tabular-nums text-[var(--og-faint)]">
          {installed} of {rows.length} installed
          {onDisk > 0 ? ` · ${formatBytes(onDisk)} on this Mac` : ""}
        </p>
      </div>
      <p className="m-0 mt-1 text-[13px] leading-relaxed text-[var(--nova-muted)]">{blurb}</p>
    </header>
  );
}

/// The AI dub's folder: where it is, the drive to connect, and its actions.
function DubFolder({ status }: { status: DubSetupStatus | undefined }) {
  const confirm = useConfirm();
  const { action, query } = useDubSetup();
  const [error, setError] = useState<string | null>(null);
  if (!status) return <Skeleton className="my-4 h-10" />;
  const run = (command: Parameters<typeof action.mutateAsync>[0]) => {
    setError(null);
    return action.mutateAsync(command).catch((e: unknown) => setError(errorMessage(e)));
  };
  async function link() {
    const path = await chooseDubFolder("link").catch(() => null);
    if (path) await run({ command: "link_dub_folder", args: { path } });
  }
  async function forget(s: DubSetupStatus) {
    const yes = await confirm(
      s.managed
        ? {
            title: "Remove the whole AI dub?",
            description: `This deletes its environment, every part and the dubs already made from ${s.root ?? "its folder"}.`,
            confirmLabel: "Remove AI dub",
            destructive: true,
          }
        : {
            title: "Forget this dub folder?",
            description: `Nova stops using ${s.root ?? "the folder"}. Nothing in it is deleted.`,
            confirmLabel: "Forget folder",
          }
    );
    if (yes) await run({ command: "remove_dub" });
  }
  const dev = status.source === "environment";
  const busy = action.isPending;
  const where = status.root ? (
    <span className="break-all font-mono text-[12px] text-[var(--nova-text)]">{status.root}</span>
  ) : null;

  return (
    <div className="border-b border-white/5 py-3" data-dub-folder>
      {status.state === "unavailable" ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="status">
          <Glyph name="unavailable" className="h-5 w-5 shrink-0 text-[var(--og-accent)]" />
          <p className="m-0 min-w-0 flex-1 text-[13px] text-[var(--nova-muted)]">
            <span className="text-[var(--nova-text)]">
              {status.volume ? `Connect “${status.volume}”` : "The dub folder can’t be found"}
            </span>
            {" · "}
            {where}
          </p>
          <div className="flex flex-wrap items-center">
            <Button
              variant="ghost"
              size="sm"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <Glyph name="refresh" />
              Check again
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void link()}>
              Use another folder…
            </Button>
            {!dev && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void forget(status)}>
                Forget
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Glyph name="storage" className="h-5 w-5 shrink-0 text-[var(--og-muted)]" />
          <p className="m-0 min-w-0 flex-1 text-[13px] text-[var(--nova-muted)]">
            {where ? (
              <>
                {where}
                {dev ? " · set by NOVA_DUB_ROOT" : status.managed ? "" : " · linked folder"}
                {status.freeBytes != null ? ` · ${formatBytes(status.freeBytes)} free` : ""}
                {status.warm ? " · loaded and waiting" : ""}
              </>
            ) : (
              "No folder yet. Downloading asks where to put it; an external drive works if it is APFS or Mac OS Extended."
            )}
          </p>
          <div className="flex flex-wrap items-center">
            {status.root && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void run({ command: "reveal_dub_folder" })}
              >
                Show in Finder
              </Button>
            )}
            {!dev && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void link()}>
                {status.root ? "Use another folder…" : "Use existing folder…"}
              </Button>
            )}
            {!dev && status.root && (
              <Button
                variant="ghost"
                size="sm"
                className="is-danger"
                disabled={busy}
                onClick={() => void forget(status)}
              >
                {status.managed ? "Remove all" : "Forget"}
              </Button>
            )}
          </div>
        </div>
      )}
      {error && (
        <div className="pt-3">
          <SettingsError message={error} />
        </div>
      )}
    </div>
  );
}

/// Scroll the nearest scrolling panel (Settings' content) to `el`, leaving the
/// dialog itself where it is (`scrollIntoView` would move its clipped frame too).
function scrollWithin(el: HTMLElement | null) {
  let panel = el?.parentElement ?? null;
  while (panel && !/(auto|scroll)/.test(getComputedStyle(panel).overflowY))
    panel = panel.parentElement;
  if (!el || !panel) return;
  const top =
    el.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - 16;
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  panel.scrollTo({ top, behavior: reduce ? "auto" : "smooth" });
}

function stateWords(model: CatalogModel, item: DownloadItem | undefined): string {
  if (
    model.availability !== "available" &&
    model.onDiskBytes > 0 &&
    (item?.state === "cancelled" || item?.state === "failed" || model.availability === "unverified")
  )
    return "Partly downloaded";
  switch (model.availability) {
    case "available":
      return "Installed";
    case "unverified":
      return "Files not checked yet · download to verify";
    case "corrupt":
      return "Files need repair";
    case "unavailable":
      return model.location === "dubFolder" ? "Drive not connected" : "Library not connected";
    default:
      return "Not installed";
  }
}

function activityWords(activity: string | null): string | null {
  switch (activity) {
    case "loaded":
      return "Loaded in memory";
    case "prepared":
      return "Prepared";
    case "loading":
      return "Loading";
    case "inUse":
      return "In use";
    default:
      return null;
  }
}

function ModelRow({
  model,
  item,
  selected,
  onToggle,
  onDownload,
  onCancel,
  cancelling,
}: {
  model: CatalogModel;
  item: DownloadItem | undefined;
  selected: boolean;
  onToggle: () => void;
  onDownload: () => void;
  onCancel: () => void;
  cancelling: boolean;
}) {
  const confirm = useConfirm();
  const client = useQueryClient();
  const [token, setToken] = useState("");
  const [rowError, setRowError] = useState<string | null>(null);
  const active = isActive(item);
  const installed = model.availability === "available";
  const selectable = model.downloadable && !active;

  const remove = useMutation({
    mutationFn: () => invoke<void>("remove_model", { id: model.id }),
    onError: (e: unknown) => setRowError(errorMessage(e)),
    onSettled: () => client.invalidateQueries({ queryKey: catalogKey }),
  });
  const control = useMutation({
    mutationFn: async (enabled?: boolean) => {
      if (enabled === undefined) await invoke<boolean>("unload_model", { modelId: model.id });
      else await invoke<void>("set_model_enabled", { modelId: model.id, enabled });
    },
    onError: () =>
      setRowError(
        "Couldn’t change this model. It may be loading or in use; stop captions or wait for the work to finish, then try again."
      ),
    onSettled: () => client.invalidateQueries({ queryKey: catalogKey }),
  });
  const saveToken = useMutation({
    mutationFn: (value: string) => invoke<void>("save_hf_token", { token: value }),
    onSuccess: () => {
      setToken("");
      onDownload();
    },
    onError: (e: unknown) => setRowError(errorMessage(e)),
  });

  const meta = [
    installed && model.onDiskBytes > 0
      ? `${formatBytes(model.onDiskBytes)} on disk`
      : model.sizeBytes != null
        ? formatBytes(model.sizeBytes)
        : "Size shown as it downloads",
    model.licence,
    model.location === "external"
      ? "External library"
      : model.location === "dubFolder"
        ? "Dub folder"
        : "On this Mac",
    model.residentBytes != null ? `about ${formatBytes(model.residentBytes)} in memory` : null,
  ].filter(Boolean);

  let mark: { glyph: GlyphName; tone: string; label: string };
  if (item?.state === "downloading")
    mark = { glyph: "loading", tone: "text-[var(--og-accent)] og-spin", label: "Downloading" };
  else if (item?.state === "queued")
    mark = { glyph: "schedule", tone: "text-[var(--og-muted)]", label: "Queued" };
  else if (installed)
    mark = { glyph: "check", tone: "text-[var(--og-accent)]", label: "Installed" };
  else if (model.availability === "unavailable")
    mark = { glyph: "unavailable", tone: "text-[var(--og-muted)]", label: "Not connected" };
  else if (item?.state === "failed")
    mark = { glyph: "warning", tone: "text-[var(--nova-danger,#ff8a80)]", label: "Failed" };
  else mark = { glyph: "download", tone: "text-[var(--og-faint)]", label: "Not installed" };

  // While it downloads, the progress line says it all (the runtime reports
  // "loading" then, as the install holds the model's lock).
  const statusLine = active
    ? null
    : [stateWords(model, item), activityWords(model.activity)].filter(Boolean).join(" · ");

  return (
    <div
      role="group"
      aria-label={model.name}
      data-model-row={model.id}
      className="flex flex-wrap items-start gap-x-3 gap-y-2 py-4 sm:flex-nowrap"
    >
      {selectable ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${model.name}`}
          data-state={selected ? "checked" : "unchecked"}
          className="og-action is-icon -my-2.5 shrink-0"
          onClick={onToggle}
        >
          <Glyph name={selected ? "check" : "add"} />
        </button>
      ) : (
        <span
          className={cn(
            "-my-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center",
            mark.tone
          )}
          aria-hidden
        >
          <Glyph name={mark.glyph} className="h-[22px] w-[22px]" />
        </span>
      )}

      <div className="min-w-0 flex-1 basis-56">
        <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-[15px] text-[var(--nova-text)]">
          {model.name}
          {model.required && (
            <span className="text-[10.5px] uppercase tracking-[0.22em] text-[var(--og-accent)]">
              Required
            </span>
          )}
          {model.nonCommercial && (
            <span className="text-[10.5px] uppercase tracking-[0.22em] text-[var(--og-muted)]">
              Non-commercial
            </span>
          )}
          {model.gated && (
            <span className="text-[10.5px] uppercase tracking-[0.22em] text-[var(--og-muted)]">
              Hugging Face login
            </span>
          )}
        </p>
        <p className="m-0 mt-0.5 text-[13px] leading-relaxed text-[var(--nova-muted)]">
          {model.role}
        </p>
        <p className="m-0 mt-1 text-[12px] leading-relaxed text-[var(--og-faint)]">
          <span className="sr-only">{mark.label}. </span>
          {[statusLine, ...meta].filter(Boolean).join(" · ")}
        </p>

        {item && item.state !== "done" && <Progress item={item} />}

        {item?.state === "failed" && item.gatedUrl && (
          <div className="mt-3 space-y-3">
            <p className="m-0 text-[13px] leading-relaxed text-[var(--nova-muted)]">
              The diarization model is free but gated. Sign in to Hugging Face, accept its terms on
              the model page, then paste a read token from your account’s Access Tokens page. Nova
              keeps it where <span className="font-mono text-[12px]">hf auth login</span> does, on
              this Mac.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void invoke("open_dub_model_page", { url: item.gatedUrl }).catch(() => undefined)
                }
              >
                Open the model page
              </Button>
              <div className="min-w-56 flex-1">
                <TextInput
                  value={token}
                  onChange={setToken}
                  placeholder="hf_…"
                  ariaLabel="Hugging Face read token"
                  secret
                />
              </div>
              <Button
                size="sm"
                disabled={saveToken.isPending || token.trim().length === 0}
                onClick={() => saveToken.mutate(token)}
              >
                Save token and continue
              </Button>
            </div>
          </div>
        )}

        {rowError && (
          <p role="alert" className="m-0 mt-2 text-[13px] text-[var(--nova-danger,#ff8a80)]">
            {rowError}
          </p>
        )}

        {(model.includes.length > 0 || model.notes.length > 0) && (
          <details className="group mt-2">
            <summary className="og-action is-quiet is-small -ml-1 !min-h-8 cursor-pointer list-none px-1 [&::-webkit-details-marker]:hidden">
              <Glyph name="chevron-down" className="transition-transform group-open:rotate-180" />
              {model.includes.length > 0 ? "What’s included" : "About"}
            </summary>
            <ul className="m-0 mt-1 list-none space-y-1 p-0 text-[12.5px] leading-relaxed text-[var(--nova-muted)]">
              {[...model.includes, ...model.notes].map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <div className="-my-2.5 flex shrink-0 flex-wrap items-center justify-end">
        {active && item?.cancellable && (
          <Button variant="ghost" size="sm" disabled={cancelling} onClick={onCancel}>
            <Glyph name="close" />
            {item.state === "queued" ? "Remove from queue" : "Cancel"}
          </Button>
        )}
        {!active &&
          model.downloadable &&
          (item?.state === "failed" || item?.state === "cancelled") && (
            <Button size="sm" onClick={onDownload}>
              <Glyph name={item.state === "failed" ? "retry" : "download"} />
              {item.state === "failed" ? "Retry" : "Resume"}
            </Button>
          )}
        {selectable && item?.state !== "failed" && item?.state !== "cancelled" && (
          <Button variant="ghost" size="sm" onClick={onDownload}>
            <Glyph name="download" />
            Download
          </Button>
        )}
        {installed && (model.activity === "loaded" || model.activity === "prepared") && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Free memory for ${model.name}`}
            disabled={control.isPending}
            onClick={() => control.mutate(undefined)}
          >
            Free memory
          </Button>
        )}
        {installed && model.enabled !== null && (
          <label className="inline-flex items-center text-[12px] text-[var(--og-muted)]">
            <Switch
              checked={model.enabled}
              aria-label={`${model.enabled ? "Disable" : "Enable"} ${model.name}`}
              disabled={
                control.isPending || model.activity === "inUse" || model.activity === "loading"
              }
              onCheckedChange={(on) => control.mutate(on)}
            />
            {model.enabled ? "On" : "Off"}
          </label>
        )}
        {model.removable && !active && (
          <Button
            variant="ghost"
            size="sm"
            className="is-danger"
            disabled={remove.isPending}
            onClick={() => {
              setRowError(null);
              void confirm({
                title: `Remove ${model.name}?`,
                description:
                  model.location === "dubFolder"
                    ? "Its files leave the dub folder. Dubs already made stay; download it again to use it."
                    : "Its files leave this Mac. Captions and translations already made stay saved; download it again to use it.",
                confirmLabel: "Remove",
                destructive: true,
              }).then((yes) => yes && remove.mutate());
            }}
          >
            <Glyph name="trash" />
            Remove
          </Button>
        )}
      </div>
    </div>
  );
}

function Progress({ item }: { item: DownloadItem }) {
  const known = item.totalBytes != null && item.totalBytes > 0;
  const percent = known
    ? Math.min(100, Math.round((item.downloadedBytes / (item.totalBytes as number)) * 100))
    : null;
  let text: string;
  if (item.state === "queued") text = "Waiting in the queue";
  else if (item.state === "cancelled")
    text = `Stopped${known ? ` at ${percent}%` : ""} · resuming keeps what is downloaded`;
  else if (item.state === "failed") text = item.error ?? "The download stopped";
  else
    text = [
      percent != null ? `${percent}%` : "Downloading",
      known
        ? `${formatBytes(item.downloadedBytes)} of ${formatBytes(item.totalBytes as number)}`
        : null,
      item.bytesPerSec != null ? formatRate(item.bytesPerSec) : null,
      item.etaSec != null ? formatEta(item.etaSec) : null,
      item.detail,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div className="mt-2 space-y-1.5" role="status">
      {item.state !== "failed" && (
        <div
          role="progressbar"
          aria-label={`${item.name} download`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          className="relative h-px overflow-hidden bg-[var(--og-line)]"
        >
          <div
            className={cn(
              "absolute inset-y-0 left-0 bg-[var(--og-accent)] transition-[width] duration-500 ease-[var(--nova-ease)] motion-reduce:transition-none",
              percent == null && item.state === "downloading" && "nova-progress-indeterminate w-1/4"
            )}
            style={
              percent != null ? { width: `${percent}%`, height: "2px", top: "-0.5px" } : undefined
            }
          />
        </div>
      )}
      <p
        className={cn(
          "m-0 text-[12px] tabular-nums",
          item.state === "failed" ? "text-[var(--nova-danger,#ff8a80)]" : "text-[var(--nova-muted)]"
        )}
      >
        {text}
      </p>
    </div>
  );
}

/// The queue at the top of Settings → Models while anything is in it.
export function QueueStrip() {
  const queue = useModelQueue();
  const { summary, items } = queue;
  if (items.length === 0) return null;
  const position = summary.current
    ? items.filter((i) => i.state !== "cancelled").indexOf(summary.current) + 1
    : 0;
  const total = items.filter((i) => i.state !== "cancelled").length;
  const percent = summary.progress != null ? Math.round(summary.progress * 100) : null;
  const line = summary.current
    ? [
        `Downloading ${position} of ${total}`,
        summary.totalBytes > 0
          ? `${formatBytes(summary.downloadedBytes)} of ${formatBytes(summary.totalBytes)}`
          : null,
        summary.bytesPerSec != null ? formatRate(summary.bytesPerSec) : null,
        summary.etaSec != null ? formatEta(summary.etaSec) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : summary.active.length > 0
      ? "Starting…"
      : [
          summary.finished ? `${summary.finished} downloaded` : null,
          summary.failed ? `${summary.failed} failed` : null,
          items.length - summary.finished - summary.failed > 0
            ? `${items.length - summary.finished - summary.failed} stopped`
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <section aria-label="Downloads" className="flex flex-col gap-2" data-model-queue>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p
          className="m-0 flex items-center gap-2 text-[13px] text-[var(--nova-text)]"
          role="status"
        >
          <Glyph
            name={summary.current ? "download" : summary.failed ? "warning" : "check"}
            className="h-[18px] w-[18px] text-[var(--og-accent)]"
          />
          <span className="tabular-nums">{line}</span>
        </p>
        {summary.active.length < items.length && (
          <Button
            variant="ghost"
            size="sm"
            disabled={queue.clear.isPending}
            onClick={() => queue.clear.mutate()}
          >
            Clear finished
          </Button>
        )}
      </div>
      {summary.current && (
        <div
          role="progressbar"
          aria-label="All downloads"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          className="relative h-px bg-[var(--og-line)]"
        >
          <div
            className="absolute left-0 top-[-0.5px] h-[2px] bg-[var(--og-accent)] transition-[width] duration-500 motion-reduce:transition-none"
            style={{ width: `${percent ?? 0}%` }}
          />
        </div>
      )}
    </section>
  );
}
