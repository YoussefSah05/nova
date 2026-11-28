import { useEffect, useState } from "react";

/// `value` once it has stopped changing for `ms` (fetch metadata only for a
/// title the viewer settled on, not every title scrolled past).
export function useSettled<T>(value: T, ms = 350): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
