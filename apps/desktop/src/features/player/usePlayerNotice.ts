//! State for the player notice: one message at a time, shown for a second
//! and then faded out.

import { useCallback, useEffect, useRef, useState } from "react";

export const NOTICE_VISIBLE_MS = 1_000;
export const NOTICE_EXIT_MS = 150;

export interface Notice {
  id: number;
  text: string;
  leaving: boolean;
}

export function usePlayerNotice(): { notice: Notice | null; show: (text: string) => void } {
  const [notice, setNotice] = useState<Notice | null>(null);
  const counter = useRef(0);
  const timers = useRef<number[]>([]);

  const clear = () => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  };

  const show = useCallback((text: string) => {
    clear();
    counter.current += 1;
    const id = counter.current;
    setNotice({ id, text, leaving: false });
    timers.current.push(
      window.setTimeout(() => {
        setNotice((n) => (n?.id === id ? { ...n, leaving: true } : n));
        timers.current.push(
          window.setTimeout(() => setNotice((n) => (n?.id === id ? null : n)), NOTICE_EXIT_MS)
        );
      }, NOTICE_VISIBLE_MS)
    );
  }, []);

  useEffect(() => clear, []);

  return { notice, show };
}
