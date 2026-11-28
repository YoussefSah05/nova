//! Transient scene state shared by the Orbit stage and its renderers. Lives
//! in a ref and is read every frame: never React state, never global state.

export interface OrbitMotion {
  /// Continuous position from native scroll (in titles).
  target: number;
  /// Smoothed position the renderer last drew (written by the renderer).
  current: number;
  /// Committed title.
  active: number;
  /// Title under the pointer, if any (does not change the committed one).
  hovered: number | null;
  /// Details revealed for the committed title.
  reveal: boolean;
  /// Normalized pointer, -1..1; zeroed while scrolling, on touch and under
  /// reduced motion.
  pointer: { x: number; y: number };
  /// Where the focused title sits, as a shift of the view in fractions of the
  /// stage: x < 0 moves it left (details on the right), y < 0 moves it up.
  framing: { x: number; y: number };
  /// No camera travel: positions jump.
  still: boolean;
}

export function createMotion(position = 0): OrbitMotion {
  return {
    target: position,
    current: position,
    active: Math.round(position),
    hovered: null,
    reveal: false,
    pointer: { x: 0, y: 0 },
    framing: { x: 0, y: 0 },
    still: false,
  };
}
