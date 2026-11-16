//! The player's keyboard shortcuts as data: the help sheet lists them and the
//! control-bar tooltips show their keys. The handler is `usePlayerKeyboard`;
//! its tests check that every entry here is handled.

export type ShortcutId =
  | "playPause"
  | "seek"
  | "skip"
  | "volume"
  | "mute"
  | "fullscreen"
  | "captions"
  | "captionsMenu"
  | "speed"
  | "speedReset"
  | "subDelay"
  | "nextEpisode"
  | "zap"
  | "guide"
  | "audioDelay"
  | "cinema"
  | "pip"
  | "frame"
  | "jump"
  | "help"
  | "back";

export interface PlayerShortcut {
  id: ShortcutId;
  /// Keys as shown to the viewer; each entry is one key or chord.
  keys: string[];
  label: string;
  /// Only while watching a film or an episode, not live TV.
  vodOnly?: boolean;
  /// Only on live TV.
  liveOnly?: boolean;
}

export const PLAYER_SHORTCUTS: PlayerShortcut[] = [
  { id: "playPause", keys: ["Space", "K"], label: "Play or pause" },
  { id: "seek", keys: ["←", "→"], label: "Back or forward 5 seconds", vodOnly: true },
  {
    id: "skip",
    keys: ["J", "L", "Shift ←", "Shift →"],
    label: "Back or forward 10 seconds",
    vodOnly: true,
  },
  { id: "jump", keys: ["0–9"], label: "Jump to 0–90% of the way through", vodOnly: true },
  { id: "frame", keys: [",", "."], label: "Previous or next frame, while paused", vodOnly: true },
  { id: "speed", keys: ["[", "]"], label: "Slower or faster", vodOnly: true },
  { id: "speedReset", keys: ["\\"], label: "Normal speed", vodOnly: true },
  { id: "subDelay", keys: ["Z", "X"], label: "Subtitles 0.1 s earlier or later", vodOnly: true },
  {
    id: "audioDelay",
    keys: ["Shift Z", "Shift X"],
    label: "Audio 0.1 s earlier or later",
    vodOnly: true,
  },
  { id: "nextEpisode", keys: ["Shift N"], label: "Next episode", vodOnly: true },
  { id: "zap", keys: ["Page Up", "Page Down"], label: "Next or previous channel", liveOnly: true },
  { id: "guide", keys: ["G"], label: "Show or hide the guide", liveOnly: true },
  { id: "volume", keys: ["↑", "↓"], label: "Volume up or down" },
  { id: "mute", keys: ["M"], label: "Mute or unmute" },
  { id: "captions", keys: ["C"], label: "Cycle caption mode", vodOnly: true },
  { id: "captionsMenu", keys: ["Shift C"], label: "Open subtitles and translation" },
  { id: "cinema", keys: ["T"], label: "Cinema mode" },
  { id: "fullscreen", keys: ["F"], label: "Full screen" },
  { id: "pip", keys: ["P"], label: "Picture in picture" },
  { id: "help", keys: ["?"], label: "Show these shortcuts" },
  { id: "back", keys: ["Esc"], label: "Leave cinema mode or full screen, then close" },
];

/// Key shown in a control's tooltip, e.g. "K" for play.
export const SHORTCUT_HINT = {
  playPause: "K",
  skipBack: "J",
  skipForward: "L",
  mute: "M",
  fullscreen: "F",
  cinema: "T",
  pip: "P",
  help: "?",
  guide: "G",
  captionsMenu: "Shift+C",
} as const;
