//! The shell's overlays (command palette, settings, add playlist) and the
//! query handed to the Search section. Provided by `ShellProvider.tsx`;
//! navigation shortcuts pause while an overlay is open.

import { createContext, useContext } from "react";

export interface Shell {
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  openSettings: () => void;
  openAddSource: () => void;
  /// An overlay or the player owns the keyboard.
  overlayOpen: boolean;
  /// The last query handed to the Search section (the palette's "See all
  /// results"); `seq` changes on every request, even for the same text.
  searchRequest: SearchRequest | null;
  requestSearch: (query: string) => void;
}

export interface SearchRequest {
  query: string;
  seq: number;
}

export const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell outside ShellProvider");
  return shell;
}
