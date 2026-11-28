//! Whether the sidebar is pinned open, remembered across launches.

import { useEffect, useState } from "react";

const PIN_KEY = "nova.sidebar.pinned";
function readPinned(): boolean {
  try {
    return window.localStorage?.getItem(PIN_KEY) === "1";
  } catch {
    return false;
  }
}

/// Whether the sidebar is pinned open, remembered across launches.
export function useSidebarPinned() {
  const [pinned, setPinned] = useState(readPinned);
  useEffect(() => {
    try {
      window.localStorage?.setItem(PIN_KEY, pinned ? "1" : "0");
    } catch {
      // Private storage: the choice lasts the session.
    }
  }, [pinned]);
  return [pinned, setPinned] as const;
}
