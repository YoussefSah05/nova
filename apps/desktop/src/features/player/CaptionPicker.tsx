//! Captions menu — the popover behind the CC button.
//!
//! Display mode (off / source). Live transcription status flows in via
//! `sourceNote`.

import { useEffect, useRef } from "react";
import { Captions } from "lucide-react";

import { cn } from "@/lib/utils";
import type { CaptionMode } from "./CaptionOverlay";
import type { NativeTrack } from "./playerTypes";
import { subtitleTrackLabel } from "./subtitleSync";

interface CaptionPickerProps {
  mode: CaptionMode;
  onChange: (next: CaptionMode) => void;
  open: boolean;
  onClose: () => void;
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
}

interface ModeOption {
  value: CaptionMode;
  label: string;
}

const OPTIONS: ModeOption[] = [
  { value: "off", label: "Off" },
  { value: "source", label: "Source language" },
  { value: "translation", label: "Translation" },
  { value: "dual", label: "Source + translation" },
];

export function CaptionPicker({
  mode,
  onChange,
  open,
  onClose,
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
}: CaptionPickerProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      role="menu"
      className={cn(
        "nova-glass nova-panel-enter absolute bottom-12 right-0 z-30 w-80 max-h-[70vh] overflow-y-auto rounded-xl",
        "text-sm text-white"
      )}
    >
      <p className="px-3 py-2 text-[11px] uppercase tracking-wider text-white/55">Captions</p>
      <ul role="group" aria-label="Caption display mode" className="pb-1">
        {OPTIONS.map((opt) => {
          const isActive = mode === opt.value;
          return (
            <li key={opt.value}>
              <button
                role="menuitemradio"
                aria-label={opt.label}
                aria-checked={isActive}
                disabled={isLive && opt.value !== "off"}
                onClick={() => {
                  onChange(opt.value);
                  onClose();
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors",
                  "hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
                  isActive && "bg-white/10 text-white"
                )}
              >
                <span>{opt.label}</span>
                {isActive && (
                  <span className="text-[11px] text-[var(--color-accent)]">Selected</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {fileSubtitles.length > 0 && (
        <div className="border-t border-white/10">
          <p className="px-3 py-2 text-[11px] uppercase tracking-wider text-white/55">
            Subtitles in this file
          </p>
          <ul role="group" aria-label="Subtitles in this file" className="pb-1">
            {[
              { id: null, label: "Off" },
              ...fileSubtitles.map((t) => ({ id: t.id, label: subtitleTrackLabel(t) })),
            ].map((opt) => {
              const isActive = fileSubtitleId === opt.id;
              return (
                <li key={opt.id ?? "off"}>
                  <button
                    role="menuitemradio"
                    aria-label={opt.id === null ? "File subtitles off" : opt.label}
                    aria-checked={isActive}
                    onClick={() => {
                      onFileSubtitle?.(opt.id);
                      onClose();
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors",
                      "hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring",
                      isActive && "bg-white/10 text-white"
                    )}
                  >
                    <span className="truncate">{opt.label}</span>
                    {isActive && (
                      <span className="text-[11px] text-[var(--color-accent)]">Selected</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="border-t border-white/10 px-3 py-3">
        {isLive ? (
          <p className="text-xs text-white/55">Live AI captions are not available yet.</p>
        ) : (
          <>
            {sourceNote && (
              <p role="status" className="mb-2 text-xs text-white/65">
                {sourceNote}
              </p>
            )}
            <p className="mb-3 text-xs leading-relaxed text-white/55">
              The first caption needs 8 to 11 seconds of audio; later windows are 30 seconds and run
              ahead of playback. Translations follow. Model status and enable/disable controls are
              in Settings → Models.
            </p>
            <p className="text-xs text-primary">Translate to · on this Mac</p>
            <div role="group" aria-label="Translation target" className="mt-2 flex gap-1">
              {[
                ["en", "English"],
                ["fr", "French"],
                ["ar", "Arabic"],
              ].map(([lang, label]) => (
                <button
                  key={lang}
                  role="menuitemradio"
                  aria-checked={targetLang === lang}
                  className={cn(
                    "rounded px-2 py-2 text-xs transition-colors hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring",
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
                role="menuitem"
                onClick={onRetryTranslation}
                className="mt-2 rounded px-2 py-1 text-xs text-primary hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring"
              >
                Retry translation
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/// Toolbar button + integrated popover.
export function CaptionButton({
  mode,
  onChange,
  open,
  onToggle,
  onClose,
  sourceNote,
  targetLang,
  onTargetChange,
  translationNote,
  translationFailed,
  onRetryTranslation,
  isLive,
  fileSubtitles,
  fileSubtitleId,
  onFileSubtitle,
}: {
  mode: CaptionMode;
  onChange: (m: CaptionMode) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  sourceNote?: string | null;
  targetLang?: string;
  onTargetChange?: (lang: string) => void;
  translationNote?: string | null;
  translationFailed?: boolean;
  onRetryTranslation?: () => void;
  isLive?: boolean;
  fileSubtitles?: NativeTrack[];
  fileSubtitleId?: number | null;
  onFileSubtitle?: (id: number | null) => void;
}) {
  const active = mode !== "off" || fileSubtitleId != null;
  return (
    <div className="relative">
      <button
        onClick={onToggle}
        aria-label="Captions"
        title="Captions"
        className={cn(
          "flex h-9 w-9 items-center justify-center rounded-full text-white/85",
          "transition-all hover:bg-white/15 hover:text-white hover:scale-105 active:scale-95",
          active && "bg-white/15 text-white"
        )}
      >
        <Captions className="h-5 w-5" />
      </button>
      <CaptionPicker
        mode={mode}
        onChange={onChange}
        open={open}
        onClose={onClose}
        sourceNote={sourceNote}
        targetLang={targetLang}
        onTargetChange={onTargetChange}
        translationNote={translationNote}
        translationFailed={translationFailed}
        onRetryTranslation={onRetryTranslation}
        isLive={isLive}
        fileSubtitles={fileSubtitles}
        fileSubtitleId={fileSubtitleId}
        onFileSubtitle={onFileSubtitle}
      />
    </div>
  );
}
