//! Nova's icon set: Open Geometry glyphs under the names the app already uses.
//! Several names share one glyph on purpose (one symbol per meaning).

import { glyph, type GlyphIcon } from "./named";

export { Glyph, type GlyphName, type GlyphProps } from "./Glyph";
export { glyph, type GlyphIcon } from "./named";
export { strokeFor } from "./stroke";
export { GLYPHS } from "./glyphs";

/// The component type of any icon in this set.
export type NovaIcon = GlyphIcon;

// Navigation
export const Compass = glyph("discover");
export const Orbit = glyph("discover");
export const Universe = glyph("universe");
export const Radio = glyph("live");
export const Tv = glyph("live");
export const TvIcon = Tv;
export const Tv2Icon = Tv;
export const MonitorPlay = glyph("watch-live");
export const Film = glyph("movies");
export const FilmIcon = Film;
export const Clapperboard = glyph("series");
export const Search = glyph("search");
export const SearchIcon = Search;
export const SearchXIcon = glyph("search-clear");
export const Sparkles = glyph("new");
export const SparklesIcon = Sparkles;
export const Settings = glyph("settings");
export const SettingsIcon = Settings;
export const Settings2 = Settings;
export const SlidersHorizontal = glyph("filter");
export const ArrowLeft = glyph("back");
export const ArrowRight = glyph("forward");
export const ArrowRightIcon = ArrowRight;
export const ArrowUp = glyph("chevron-up");
export const ArrowUpRight = glyph("explore");
export const ChevronLeft = glyph("chevron-left");
export const ChevronLeftIcon = ChevronLeft;
export const ChevronRight = glyph("chevron-right");
export const ChevronRightIcon = ChevronRight;
export const ChevronDown = glyph("chevron-down");
export const ChevronsRight = glyph("resume");
export const PanelLeftOpen = glyph("sidebar-open");
export const PanelLeftClose = glyph("sidebar-close");
export const PanelTop = glyph("layout");
export const X = glyph("close");
export const XIcon = X;

// Media and library
export const Play = glyph("play");
export const PlayIcon = Play;
export const Plus = glyph("add");
export const Saved = glyph("saved");
export const Trailer = glyph("trailer");
export const PlusIcon = Plus;
export const Minus = glyph("remove");
export const Bookmark = glyph("save");
export const BookmarkIcon = Bookmark;
export const BookmarkPlus = Bookmark;
export const Heart = glyph("favorite");
export const HeartIcon = Heart;
export const Star = glyph("rate");
export const HistoryIcon = glyph("history");
export const Info = glyph("info");
export const InfoIcon = Info;
export const ListVideo = glyph("queue-next");
export const LayoutGrid = glyph("view-grid");
export const LayoutList = glyph("view-list");
export const Rows3 = glyph("view-list");

// Player
export const Pause = glyph("pause");
export const SkipBack = glyph("previous");
export const SkipForward = glyph("next");
export const Volume1 = glyph("volume");
export const Volume2 = glyph("volume");
export const VolumeX = glyph("mute");
export const Captions = glyph("subtitles");
export const Subtitles = Captions;
export const MessageSquareQuoteIcon = glyph("quote");
export const Headphones = glyph("headphones");
export const Maximize = glyph("expand");
export const Minimize = glyph("collapse");
export const PictureInPicture = glyph("pip");
export const Cast = glyph("cast");
export const Airplay = glyph("airplay");
export const Focus = glyph("focus");

// Account and settings
export const LogOutIcon = glyph("sign-out");
export const Users = glyph("users");
export const UserCog = glyph("profile");
export const Palette = glyph("palette");
export const Globe2 = glyph("language");
export const ShieldCheck = glyph("shield");
export const Cpu = glyph("cpu");
export const CpuIcon = Cpu;
export const HardDrive = glyph("storage");

// System
export const Check = glyph("check");
export const CheckIcon = Check;
export const RotateCw = glyph("refresh");
export const RotateCwIcon = RotateCw;
export const RotateCcw = glyph("restart");
export const Loader2 = glyph("loading");
export const AlertCircle = glyph("error");
export const AlertCircleIcon = AlertCircle;
export const AlertTriangleIcon = glyph("warning");
export const Pencil = glyph("edit");
export const Trash2 = glyph("trash");
