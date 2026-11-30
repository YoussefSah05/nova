//! The AI dub's folder and parts, shared by Settings → Models (the AI dub group)
//! and the player's audio menu. Parts download through the models queue.

import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DubSetupStatus } from "@/types/generated/DubSetupStatus";

export const dubSetupKey = ["dub", "setup"] as const;

/// A drive being connected changes the state without an event.
function pollInterval(status: DubSetupStatus | undefined): number | false {
  return status?.state === "unavailable" ? 4000 : false;
}

export function useDubSetup(enabled = true) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: dubSetupKey,
    queryFn: () => invoke<DubSetupStatus>("dub_setup_status"),
    enabled,
    refetchInterval: (q) => pollInterval(q.state.data),
  });

  const action = useMutation({
    mutationKey: ["dub", "setup", "action"],
    mutationFn: ({ command, args }: { command: DubSetupCommand; args?: Record<string, unknown> }) =>
      invoke<void>(command, args),
    onSettled: async () => {
      // The dub's status, the player's languages and the catalog's dub rows.
      await client.invalidateQueries({ queryKey: ["dub"] });
      await client.invalidateQueries({ queryKey: ["models", "catalog"] });
    },
  });

  return { query, status: query.data, action };
}

export type DubSetupCommand =
  | "link_dub_folder"
  | "remove_dub"
  | "save_hf_token"
  | "reveal_dub_folder"
  | "open_dub_model_page";

/// Ask for a folder; `null` when the panel was cancelled.
export function chooseDubFolder(purpose: "install" | "link"): Promise<string | null> {
  return invoke<string | null>("choose_dub_folder", { purpose });
}

/// The message of a rejected command (Nova's commands reject with `ApiError`).
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string") return record.message;
    const inner = Object.values(record).find((v) => typeof v === "string");
    if (typeof inner === "string") return inner;
  }
  return "Something went wrong";
}
