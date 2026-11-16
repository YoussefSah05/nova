//! How a whole-title job reads on the title page.

import type { AiTitleJob } from "@/types";
import type { PrepareLanguage } from "./useTitleJob";

export const LANGUAGES: Record<PrepareLanguage, string> = {
  en: "English",
  fr: "French",
  ar: "Arabic",
};

function languageName(code: string | null) {
  return code && code in LANGUAGES ? LANGUAGES[code as PrepareLanguage] : null;
}

const minutes = (sec: number) => Math.max(0, Math.round(sec / 60));
const count = (n: number) => n.toLocaleString("en");

const PAUSED: Record<NonNullable<AiTitleJob["waitReason"]>, string> = {
  playback: "Paused while something plays",
  memory: "Paused while memory is low",
  busy: "Paused for other work",
};

/** What a running or finished job says, and how far it is (0–1), if known. */
export function describeJob(job: AiTitleJob): {
  text: string;
  progress: number | null;
  tone: "active" | "paused" | "done" | "failed";
} {
  const target = languageName(job.targetLang);
  switch (job.state) {
    case "queued":
      return { text: "Waiting to start", progress: null, tone: "active" };
    case "running":
    case "waiting": {
      const paused = job.state === "waiting" ? PAUSED[job.waitReason ?? "busy"] : null;
      const tone = paused ? "paused" : "active";
      // "<what> · <how far>"; a paused job says why instead of what.
      const line = (doing: string, far: string | null) =>
        [paused ?? doing, far].filter(Boolean).join(" · ");
      if (job.stage === "translate") {
        const total = job.totalLines ?? 0;
        const done = job.translatedLines ?? 0;
        return {
          text: line(
            `Translating to ${target ?? "your language"}`,
            total > 0 ? `${count(done)} of ${count(total)} lines` : null
          ),
          progress: total > 0 ? done / total : null,
          tone,
        };
      }
      if (job.stage !== "transcribe") {
        return { text: paused ?? "Starting", progress: null, tone };
      }
      const covered = job.coveredSec ?? 0;
      const duration = job.durationSec ?? 0;
      return {
        text: line(
          "Transcribing",
          duration > 0
            ? `${minutes(covered)} of ${minutes(duration)} min`
            : `${minutes(covered)} min done`
        ),
        progress: duration > 0 ? Math.min(1, covered / duration) : null,
        tone,
      };
    }
    case "done":
      return {
        text: target ? `Captions and ${target} translation ready` : "Captions ready",
        progress: null,
        tone: "done",
      };
    case "failed":
      return {
        text: job.error ? `Couldn't prepare captions: ${job.error}` : "Couldn't prepare captions",
        progress: null,
        tone: "failed",
      };
    case "cancelled":
      return { text: "Stopped", progress: null, tone: "active" };
  }
}
