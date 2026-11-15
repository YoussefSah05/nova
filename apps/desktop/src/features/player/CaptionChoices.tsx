//! The Subtitles page of the Audio & subtitles panel: caption mode, subtitle
//! tracks in the file, the translation target and caption status.

import { cn } from "@/lib/utils";
import type { CaptionMode } from "./CaptionOverlay";
import type { NativeTrack } from "./playerTypes";
import { PanelOptions } from "./PlayerPanel";
import { CAPTION_MODE_LABEL, subtitleTrackLabel } from "./subtitleSync";

const MODES: CaptionMode[] = ["off", "source", "translation", "dual"];

const TRANSLATION_TARGETS: [string, string][] = [
  ["en", "English"],
  ["fr", "French"],
  ["ar", "Arabic"],
];

export function CaptionChoices({
  mode,
  onChange,
  onDone,
  sourceNote,
  targetLang = "en",
  onTargetChange,
  translationNote,
  translationFailed,
  onRetryTranslation,
  isLive = false,
  fileSubtitles = [],
  fileSubtitleId = null,
  onFileSubtitle,
}: {
  mode: CaptionMode;
  onChange: (next: CaptionMode) => void;
  /// Called after a mode or subtitle-track choice (the panel goes back).
  onDone?: () => void;
  /// Live status for the "Source language" row, or null.
  sourceNote?: string | null;
  targetLang?: string;
  onTargetChange?: (lang: string) => void;
  translationNote?: string | null;
  translationFailed?: boolean;
  onRetryTranslation?: () => void;
  isLive?: boolean;
  /// Subtitle tracks in the file; the section shows only when there are some.
  fileSubtitles?: NativeTrack[];
  fileSubtitleId?: number | null;
  onFileSubtitle?: (id: number | null) => void;
}) {
  return (
    <div>
      <PanelOptions
        label="Caption display mode"
        heading="Captions"
        options={MODES.map((m) => ({
          key: m,
          label: CAPTION_MODE_LABEL[m],
          checked: mode === m,
          disabled: isLive && m !== "off",
        }))}
        onSelect={(key) => {
          onChange(key as CaptionMode);
          onDone?.();
        }}
      />
      {fileSubtitles.length > 0 && (
        <div className="mt-1 border-t border-white/10">
          <PanelOptions
            label="Subtitles in this file"
            heading="Subtitles in this file"
            options={[
              {
                key: "off",
                label: "Off",
                ariaLabel: "File subtitles off",
                checked: fileSubtitleId === null,
              },
              ...fileSubtitles.map((t) => ({
                key: String(t.id),
                label: subtitleTrackLabel(t),
                checked: fileSubtitleId === t.id,
              })),
            ]}
            onSelect={(key) => {
              onFileSubtitle?.(key === "off" ? null : Number(key));
              onDone?.();
            }}
          />
        </div>
      )}
      <div className="mt-1 border-t border-white/10 px-3 py-3">
        {isLive ? (
          <p className="text-xs text-white/55">Live AI captions are not available yet.</p>
        ) : (
          <>
            {sourceNote && (
              <p role="status" className="mb-2 text-xs text-white/65">
                {sourceNote}
              </p>
            )}
            <p className="text-xs text-primary">Translate to · on this Mac</p>
            {/* The target stays open after a pick, so the mode can be chosen next. */}
            <div role="radiogroup" aria-label="Translation target" className="mt-2 flex gap-1">
              {TRANSLATION_TARGETS.map(([lang, label]) => (
                <button
                  key={lang}
                  type="button"
                  role="radio"
                  aria-checked={targetLang === lang}
                  className={cn(
                    "rounded px-2 py-2 text-xs transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    targetLang === lang && "bg-white/10 text-primary"
                  )}
                  onClick={() => onTargetChange?.(lang)}
                >
                  {label}
                </button>
              ))}
            </div>
            {translationNote && (
              <p role="status" className="mt-2 text-xs leading-relaxed text-white/65">
                {translationNote}
              </p>
            )}
            {translationFailed && (
              <button
                type="button"
                onClick={onRetryTranslation}
                className="mt-2 rounded px-2 py-1 text-xs text-primary hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Retry translation
              </button>
            )}
            <p className="mt-3 text-xs leading-relaxed text-white/55">
              The first caption needs 8 to 11 seconds of audio; later windows are 30 seconds and run
              ahead of playback. Translations follow. Model status and enable/disable controls are
              in Settings → Models.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
