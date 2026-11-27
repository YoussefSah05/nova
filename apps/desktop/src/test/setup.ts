import "@testing-library/jest-dom";

// Node 25+ ships its own `localStorage` global, which is unusable without
// `--localstorage-file` and hides jsdom's storage. Restore jsdom's so tests behave
// the same on every Node version.
const dom = (globalThis as { jsdom?: { window: Window } }).jsdom;
for (const key of ["localStorage", "sessionStorage"] as const) {
  if (dom && typeof globalThis[key]?.clear !== "function") {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
}
