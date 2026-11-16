import { useProfilePreference } from "@/lib/useProfilePreference";
import { DEFAULT_CAPTION_STYLE, type CaptionStyle } from "@/types";

export interface CaptionStyleState {
  style: CaptionStyle;
  setStyle: (patch: Partial<CaptionStyle>) => void;
  /// Saves at once; settles once the style is stored.
  saveStyle: (patch: Partial<CaptionStyle>) => Promise<unknown>;
}

export function useCaptionStyle(profileId: string): CaptionStyleState {
  const { value, update, save } = useProfilePreference(
    profileId,
    DEFAULT_CAPTION_STYLE,
    "get_caption_style",
    "set_caption_style",
    "style"
  );
  return { style: value, setStyle: update, saveStyle: save };
}
