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

const FINAL = new Set<AiTitleJob["state"]>(["done", "failed", "cancelled"]);

/**
 * A fetched list, keeping any job the cache already knows has finished: the
 * list may have been read just before that job's last event.
 */
export function reconcile(cached: AiTitleJob[] | undefined, fetched: AiTitleJob[]) {
  const known = new Map((cached ?? []).map((j) => [j.jobId, j]));
  return fetched.map((job) => {
    const seen = known.get(job.jobId);
    return seen && FINAL.has(seen.state) && !FINAL.has(job.state) ? seen : job;
  });
}

/**
 * The job to show for this title and audio track: the newest one that was
 * not cancelled. No track and the default track (0) are the same audio.
 */
export function jobFor(jobs: AiTitleJob[] | undefined, target: TitleJobTarget) {
  const track = target.audioTrack?.index ?? 0;
  return (jobs ?? []).find(
    (j) =>
      j.state !== "cancelled" &&
      j.mediaKind === target.mediaKind &&
      j.mediaId === target.mediaId &&
      (j.audioTrack ?? 0) === track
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
  // Read again whenever a title page opens: jobs finish while no page
  // listens for their events.
  const jobs = useQuery({
    queryKey: titleJobsKey(profileId),
    queryFn: async () => {
      const fetched = await invoke<AiTitleJob[]>("ai_title_jobs_list", { profileId });
      // Events may have landed while the list was read.
      return reconcile(qc.getQueryData<AiTitleJob[]>(titleJobsKey(profileId)), fetched);
    },
    enabled: !!target,
    staleTime: 0,
    refetchOnMount: "always",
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

  // An error belongs to the title it was about.
  const targetKey = target
    ? `${target.profileId}:${target.mediaKind}:${target.mediaId}:${target.audioTrack?.index ?? 0}`
    : "";
  const { reset: resetPrepare } = prepare;
  const { reset: resetCancel } = cancel;
  useEffect(() => {
    resetPrepare();
    resetCancel();
  }, [targetKey, resetPrepare, resetCancel]);

  return {
    job: target ? jobFor(jobs.data, target) : undefined,
    loading: jobs.isPending && !!target,
    prepare,
    cancel,
  };
}
