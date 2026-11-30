import { Skeleton } from "@/components/ui/skeleton";
import { SettingsCard, SettingsError, SettingRow } from "../SettingsUI";
import { useModelStatus } from "../modelData";
import { formatBytes } from "../format";
import { ExternalModelLibraries } from "./ExternalModelLibraries";
import { ModelCatalog, QueueStrip } from "./ModelCatalog";

/// Settings → Models: the download queue, every model in one catalog, what is
/// loaded in memory, and the model libraries on other drives.
export function ModelsSection({ focus }: { focus?: "ai-dub" } = {}) {
  const { runtime } = useModelStatus();
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm leading-relaxed text-muted-foreground">
        Models are shared by all profiles. Pick the ones you need; browsing and playback work
        without them. Downloads continue when Settings is closed.
      </p>
      <QueueStrip />
      <ModelCatalog focus={focus} />
      <SettingsCard title="Activity on this Mac">
        {runtime.isError ? (
          <div className="py-4">
            <SettingsError
              message="Model activity is unavailable."
              retry={() => void runtime.refetch()}
            />
          </div>
        ) : runtime.isPending ? (
          <Skeleton className="my-4 h-16" />
        ) : (
          <>
            <SettingRow
              title={runtime.data.activeJobs || runtime.data.busyModels ? "Working" : "Idle"}
              description={`${runtime.data.activeJobs} active jobs · ${runtime.data.queuedJobs} queued jobs · ${runtime.data.loadedModels} prepared or loaded models`}
            />
            <SettingRow
              title="Estimated model memory"
              description={`${formatBytes(runtime.data.estimatedResidentBytes)}${runtime.data.unknownResidentModels ? " · some models have no memory estimate" : ""}`}
            />
            {runtime.data.suspendedWork > 0 && (
              <p className="pb-4 text-xs text-muted-foreground">
                Some background work is waiting while you watch.
              </p>
            )}
          </>
        )}
      </SettingsCard>
      <ExternalModelLibraries />
    </div>
  );
}
