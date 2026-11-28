//! Catalog preferences and explicit enrichment. Installation lives in Models.
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import type { ProfileSettings, Source } from "@/types";
import type { EnrichModelStatus } from "@/types/generated/EnrichModelStatus";
import { Skeleton } from "@/components/ui/skeleton";
import { useProfileSettings } from "../useProfileSettings";
import { modelKeys } from "../modelData";
import {
  SelectInput,
  SettingRow,
  SettingsCard,
  SettingsButton,
  SettingsError,
  Toggle,
} from "../SettingsUI";
import { ChannelLogoDirectoryCard } from "./ChannelLogoDirectoryCard";
import { CredentialField } from "./CredentialField";

const METADATA_LANGUAGES = [
  { value: "en-US", label: "English" },
  { value: "fr-FR", label: "Français" },
  { value: "ar", label: "العربية" },
  { value: "es-ES", label: "Español" },
  { value: "de-DE", label: "Deutsch" },
  { value: "it-IT", label: "Italiano" },
  { value: "pt-BR", label: "Português (Brasil)" },
  { value: "tr-TR", label: "Türkçe" },
  { value: "nl-NL", label: "Nederlands" },
];

export function EnrichmentSection({
  profileId,
  onOpenModels,
}: {
  profileId: string;
  onOpenModels?: () => void;
}) {
  const { settings, saveSettings, loaded } = useProfileSettings(profileId);
  const credential = useQuery({
    queryKey: ["settings-credential", profileId],
    staleTime: 0,
    queryFn: () => invoke<ProfileSettings>("get_profile_settings", { profileId }),
  });
  const model = useQuery({
    queryKey: modelKeys.embedding,
    staleTime: 0,
    queryFn: () => invoke<EnrichModelStatus>("get_enrich_model_status"),
  });
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const run = async () => {
    setRunning(true);
    setMessage(null);
    setRunError(null);
    try {
      const current = await model.refetch();
      if (!current.data?.installed) {
        setRunError("Download the catalog model in Models first.");
        return;
      }
      const sources = await invoke<Source[]>("list_sources", { profileId });
      for (const source of sources)
        await invoke("start_enrichment", { profileId, sourceId: source.id });
      setMessage(
        sources.length
          ? `Enrichment queued for ${sources.length} playlist${sources.length === 1 ? "" : "s"}. You can keep browsing.`
          : "Add a playlist before running enrichment."
      );
    } catch {
      setRunError(
        "Couldn’t queue all playlists. Existing catalog content is still available; try again."
      );
    } finally {
      setRunning(false);
    }
  };
  if (credential.isError)
    return (
      <SettingsError
        message="Couldn’t load catalog preferences."
        retry={() => void credential.refetch()}
      />
    );
  if (!loaded || credential.isPending)
    return <Skeleton className="h-48" aria-label="Loading catalog preferences" />;
  return (
    <div className="flex flex-col gap-6">
      <SettingsCard title="Catalog enrichment">
        <SettingRow
          title="Refresh catalog intelligence"
          description={
            model.data?.installed
              ? "Fill missing genres and update search for your playlists."
              : "The catalog model is managed in Models."
          }
        >
          {model.data?.installed ? (
            <SettingsButton variant="primary" onClick={() => void run()} disabled={running}>
              {running ? "Queuing…" : "Run enrichment"}
            </SettingsButton>
          ) : (
            <SettingsButton onClick={() => onOpenModels?.()}>Open Models</SettingsButton>
          )}
        </SettingRow>
        {model.isError && (
          <div className="pb-4">
            <SettingsError
              message="Couldn’t check the catalog model."
              retry={() => void model.refetch()}
            />
          </div>
        )}
        {message && (
          <p role="status" className="pb-4 text-xs text-muted-foreground">
            {message}
          </p>
        )}
        {runError && (
          <div className="pb-4">
            <SettingsError message={runError} />
          </div>
        )}
      </SettingsCard>
      <SettingsCard title="TMDB metadata (optional)">
        <SettingRow
          title="Use TMDB"
          description="Fetch canonical titles, posters, backdrops, overviews and genres for movies and series."
        >
          <Toggle
            checked={settings.tmdbEnabled}
            onChange={(v) => void saveSettings({ tmdbEnabled: v })}
            label="Use TMDB"
          />
        </SettingRow>
        <SettingRow
          title="Title language"
          description="Language of TMDB titles and overviews. Original titles stay searchable; changing this refetches titles on the next run."
        >
          <SelectInput
            value={settings.metadataLanguage}
            options={METADATA_LANGUAGES}
            onChange={(v) => void saveSettings({ metadataLanguage: v })}
            ariaLabel="TMDB title language"
          />
        </SettingRow>
        <CredentialField
          label="API Read Access Token"
          service="TMDB"
          noun="token"
          placeholder="Read Access Token (or legacy API key)"
          configured={credential.data?.tmdbCredentialConfigured ?? false}
          hint={credential.data?.tmdbCredentialHint ?? null}
          onSave={async (value) => {
            await invoke("set_tmdb_credential", { profileId, credential: value });
            await credential.refetch();
          }}
          onRemove={async () => {
            await invoke("clear_tmdb_credential", { profileId });
            await credential.refetch();
          }}
          removeDescription="TMDB matching, artwork and facts stop updating until a new token is set."
          help="Free at themoviedb.org → Settings → API: copy the “API Read Access Token” (a legacy “API Key” also works). Stored only in this profile on this Mac and never shown again after saving; nothing is sent to TMDB unless this is enabled and a token is set."
        />
      </SettingsCard>

      <SettingsCard title="fanart.tv artwork (optional)">
        <CredentialField
          label="Project API key"
          service="fanart.tv"
          placeholder="fanart.tv API key"
          configured={credential.data?.fanartCredentialConfigured ?? false}
          hint={credential.data?.fanartCredentialHint ?? null}
          onSave={async (value) => {
            await invoke("set_fanart_credential", { profileId, credential: value });
            await credential.refetch();
          }}
          onRemove={async () => {
            await invoke("clear_fanart_credential", { profileId });
            await credential.refetch();
          }}
          removeDescription="Titles keep the artwork already found; new titles use TMDB artwork only."
          help="Fills a title logo or a text-free backdrop when TMDB has none, for titles TMDB matched. Free at fanart.tv → sign in → API. Only the title’s TMDB or TheTVDB id is sent, once per title; the key is stored only in this profile on this Mac."
        />
      </SettingsCard>

      <ChannelLogoDirectoryCard
        profileId={profileId}
        settings={settings}
        persist={async (next) => {
          await saveSettings({ logoDirectoryEnabled: next.logoDirectoryEnabled });
        }}
      />

      <p className="text-xs text-muted-foreground">
        Catalog enrichment fills missing genres and improves search with on-device AI. Runs
        automatically after an import once the model is installed. This product uses the TMDB API
        but is not endorsed or certified by TMDB.
      </p>
    </div>
  );
}
