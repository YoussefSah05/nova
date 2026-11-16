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

/** What a running or finished job says, and how far it is (0–1), if known. */
export function describeJob(job: AiTitleJob): {
  text: string;
  progress: number | null;
  tone: "active" | "done" | "failed";
} {
  const target = languageName(job.targetLang);
  switch (job.state) {
    case "queued":
      return { text: "Waiting to start", progress: null, tone: "active" };
    case "running":
    case "waiting": {
      if (job.stage === "translate") {
        const total = job.totalLines ?? 0;
        const done = job.translatedLines ?? 0;
        return {
          text:
            total > 0
              ? `Translating to ${target ?? "your language"} · ${count(done)} of ${count(total)} lines`
              : `Translating to ${target ?? "your language"}`,
          progress: total > 0 ? done / total : null,
          tone: "active",
        };
      }
      const covered = job.coveredSec ?? 0;
      const duration = job.durationSec ?? 0;
      if (job.stage !== "transcribe") {
        return { text: "Starting", progress: null, tone: "active" };
      }
      return {
        text:
          duration > 0
            ? `Transcribing · ${minutes(covered)} of ${minutes(duration)} min`
            : `Transcribing · ${minutes(covered)} min done`,
        progress: duration > 0 ? Math.min(1, covered / duration) : null,
        tone: "active",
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
