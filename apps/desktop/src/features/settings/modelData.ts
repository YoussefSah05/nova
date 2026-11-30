import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import type { ModelStatus } from "@/types/generated/ModelStatus";
import type { EnrichModelStatus } from "@/types/generated/EnrichModelStatus";
import type { ModelRuntimeStatus } from "@/types/generated/ModelRuntimeStatus";

export const modelKeys = {
  all: ["settings-models"] as const,
  whisper: ["settings-models", "whisper"] as const,
  embedding: ["settings-models", "embedding"] as const,
  runtime: ["settings-models", "runtime"] as const,
  action: ["settings-model-action"] as const,
};
export function useModelStatus() {
  const whisper = useQuery({
    queryKey: modelKeys.whisper,
    queryFn: () => invoke<ModelStatus>("get_model_status"),
    staleTime: 0,
    refetchInterval: 15000,
  });
  const embedding = useQuery({
    queryKey: modelKeys.embedding,
    queryFn: () => invoke<EnrichModelStatus>("get_enrich_model_status"),
    staleTime: 0,
    refetchInterval: 15000,
  });
  const runtime = useQuery({
    queryKey: modelKeys.runtime,
    queryFn: () => invoke<ModelRuntimeStatus>("model_runtime_status"),
    staleTime: 0,
    refetchInterval: 5000,
  });
  return { whisper, embedding, runtime };
}
