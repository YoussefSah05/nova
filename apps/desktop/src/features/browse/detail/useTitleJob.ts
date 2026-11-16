//! A title's whole-film AI job (E3): transcribe the whole title in the
//! background and, optionally, translate it, so the player shows captions at
//! once. The backend queues and resumes the job; this hook reads the
//! profile's job list once and then follows `ai:title:progress`.

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import type { AiTitleJob, AiTitleJobAccepted } from "@/types";

export type TitleJobTarget = {
  profileId: string;
  mediaKind: "vod" | "episode";
  mediaId: number;
  /** The chosen audio track; `null` for the default one. */
  audioTrack: { index: number; language: string | null } | null;
};

export type PrepareLanguage = "en" | "fr" | "ar";

export const titleJobsKey = (profileId: string) => ["ai-title-jobs", profileId] as const;

/** Put an event's job into the cached list (newest first). */
export function mergeJob(jobs: AiTitleJob[] | undefined, job: AiTitleJob): AiTitleJob[] {
  const rest = (jobs ?? []).filter((j) => j.jobId !== job.jobId);
  return [job, ...rest].sort((a, b) => b.jobId - a.jobId);
}

/** The newest job for this title and audio track. */
export function jobFor(jobs: AiTitleJob[] | undefined, target: TitleJobTarget) {
  const track = target.audioTrack?.index ?? null;
  return (jobs ?? []).find(
    (j) =>
      j.mediaKind === target.mediaKind &&
      j.mediaId === target.mediaId &&
      (j.audioTrack ?? null) === track
  );
}

function useJobEvents(qc: QueryClient, profileId: string) {
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen<AiTitleJob>("ai:title:progress", (e) => {
      if (e.payload.profileId !== profileId) return;
      qc.setQueryData<AiTitleJob[]>(titleJobsKey(profileId), (jobs) => mergeJob(jobs, e.payload));
    })
      .then((un) => {
        if (cancelled) un();
        else unlisten = un;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [qc, profileId]);
}

export function useTitleJob(target: TitleJobTarget | null) {
  const qc = useQueryClient();
  const profileId = target?.profileId ?? "";
  useJobEvents(qc, profileId);
  const jobs = useQuery({
    queryKey: titleJobsKey(profileId),
    queryFn: () => invoke<AiTitleJob[]>("ai_title_jobs_list", { profileId }),
    enabled: !!target,
    staleTime: Infinity,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: titleJobsKey(profileId) });

  const prepare = useMutation({
    mutationFn: (translateTo: PrepareLanguage | null) => {
      if (!target) throw new Error("No title to prepare");
      return invoke<AiTitleJobAccepted>("ai_title_job_submit", {
        profileId: target.profileId,
        mediaKind: target.mediaKind,
        mediaId: target.mediaId,
        audioTrackIndex: target.audioTrack?.index ?? null,
        trackLang: target.audioTrack?.language ?? null,
        services: translateTo ? ["translate"] : ["transcribe"],
        targetLang: translateTo,
      });
    },
    onSettled: refresh,
  });
  const cancel = useMutation({
    mutationFn: (jobId: number) => invoke<boolean>("ai_title_job_cancel", { profileId, jobId }),
    onSettled: refresh,
  });

  return {
    job: target ? jobFor(jobs.data, target) : undefined,
    loading: jobs.isPending && !!target,
    prepare,
    cancel,
  };
}
