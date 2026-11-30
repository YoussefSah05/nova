//! The model download queue (Settings → Models, the rail's indicator, the
//! player's chip): one snapshot shared through react-query, kept current by the
//! `models:queue` event.

import { useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { CatalogModel } from "@/types/generated/CatalogModel";
import type { DownloadItem } from "@/types/generated/DownloadItem";
import type { DownloadQueueSnapshot } from "@/types/generated/DownloadQueueSnapshot";

export const queueKey = ["models", "queue"] as const;
export const catalogKey = ["models", "catalog"] as const;

/// Everything that reads what is installed, refreshed when a download lands.
async function refreshInstalled(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: catalogKey }),
    client.invalidateQueries({ queryKey: ["settings-models"] }),
    client.invalidateQueries({ queryKey: ["dub"] }),
    client.invalidateQueries({ queryKey: ["capability", "semanticSearch"] }),
  ]);
}

export function useModelCatalog(enabled = true) {
  return useQuery({
    queryKey: catalogKey,
    queryFn: () => invoke<CatalogModel[]>("list_model_catalog"),
    enabled,
    // Loaded / in use changes while captions or a dub run.
    refetchInterval: 5000,
  });
}

export function useModelQueue() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: queueKey,
    queryFn: async () => {
      const snapshot = await invoke<DownloadQueueSnapshot | null>("model_download_queue");
      return snapshot?.items ?? [];
    },
    staleTime: Infinity,
  });

  // Items seen finishing, so a landing is refreshed once per hook.
  const finished = useRef(new Set<string>());
  useEffect(() => {
    let live = true;
    const unlisten = listen<DownloadQueueSnapshot>("models:queue", ({ payload }) => {
      if (!live) return;
      client.setQueryData(queueKey, payload.items);
      let landed = false;
      for (const item of payload.items) {
        const key = `${item.id}:${item.state}`;
        if (
          (item.state === "done" || item.state === "failed" || item.state === "cancelled") &&
          !finished.current.has(key)
        ) {
          finished.current.add(key);
          landed = true;
        }
        if (item.state === "queued" || item.state === "downloading") {
          for (const end of ["done", "failed", "cancelled"])
            finished.current.delete(`${item.id}:${end}`);
        }
      }
      if (landed) void refreshInstalled(client);
    }).catch(() => null);
    return () => {
      live = false;
      void unlisten.then((off) => off?.());
    };
  }, [client]);

  const items = useMemo(() => query.data ?? [], [query.data]);
  const summary = useMemo(() => summarize(items), [items]);

  const enqueue = useMutation({
    mutationFn: ({ ids, dubParent }: { ids: string[]; dubParent?: string | null }) =>
      invoke<void>("enqueue_model_downloads", { ids, dubParent: dubParent ?? null }),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => invoke<void>("cancel_model_download", { id }),
  });
  const clear = useMutation({
    mutationFn: () => invoke<void>("clear_model_downloads"),
  });

  return { items, summary, enqueue, cancel, clear, byId: (id: string) => find(items, id) };
}

function find(items: DownloadItem[], id: string): DownloadItem | undefined {
  return items.find((item) => item.id === id);
}

export interface QueueSummary {
  /// Queued or downloading.
  active: DownloadItem[];
  current: DownloadItem | undefined;
  failed: number;
  finished: number;
  /// Bytes over the active items whose size is known.
  downloadedBytes: number;
  totalBytes: number;
  /// 0..1, or null when no active size is known.
  progress: number | null;
  bytesPerSec: number | null;
  /// Time left for the whole queue at the current speed.
  etaSec: number | null;
}

export function summarize(items: DownloadItem[]): QueueSummary {
  const active = items.filter((i) => i.state === "queued" || i.state === "downloading");
  const current = items.find((i) => i.state === "downloading");
  let downloadedBytes = 0;
  let totalBytes = 0;
  for (const item of active) {
    if (item.totalBytes == null) continue;
    totalBytes += item.totalBytes;
    downloadedBytes += Math.min(item.downloadedBytes, item.totalBytes);
  }
  const bytesPerSec = current?.bytesPerSec ?? null;
  return {
    active,
    current,
    failed: items.filter((i) => i.state === "failed").length,
    finished: items.filter((i) => i.state === "done").length,
    downloadedBytes,
    totalBytes,
    progress: totalBytes > 0 ? downloadedBytes / totalBytes : null,
    bytesPerSec,
    etaSec:
      bytesPerSec && bytesPerSec > 1 && totalBytes > 0
        ? (totalBytes - downloadedBytes) / bytesPerSec
        : null,
  };
}

/// "12 MB/s" (binary megabytes, like the sizes shown next to it)
export function formatRate(bytesPerSec: number): string {
  const mb = bytesPerSec / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB/s` : `${mb.toFixed(1)} MB/s`;
}

/// "8 min left", "40 s left", "1 h 5 min left"
export function formatEta(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min left`;
}
