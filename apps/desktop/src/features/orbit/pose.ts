//! NOVA Orbit pose math, shared by the WebGL scene and the CSS fallback.
//!
//! The spec's camera path: titles sit along depth at `z = -i * DEPTH`, and the
//! camera travels toward them as the continuous position `p` grows. Expressed
//! relative to the camera (which stays level at `z = CAMERA_Z`), a title at
//! distance `d = i - p` sits `d * DEPTH` behind the focal plane. Upcoming
//! titles fan out left and right, alternating, wider the further they are, and
//! turn toward the camera by at most ±22°. Passed titles slide out of frame
//! and fade before they could cross the near plane.
//!
//! Pure functions, no React or Three: tested directly.

export type OrbitShape = "portrait" | "landscape";

/// Scroll distance (CSS px) that moves the camera by one title.
export const STEP_PX = 520;
/// Depth between consecutive titles (scene units).
export const DEPTH = 3.5;
/// Camera distance from the focal plane.
export const CAMERA_Z = 6;
/// Vertical field of view (degrees), within the spec's 38–45° range.
export const FOV = 44;
/// Largest turn toward the camera.
export const MAX_YAW = (22 * Math.PI) / 180;
/// Titles rendered around the position: two behind, four ahead.
export const WINDOW_BEHIND = 2;
export const WINDOW_AHEAD = 4;
/// Extra titles ahead whose artwork is preloaded.
export const PRELOAD_AHEAD = 2;
/// Hysteresis: the committed title moves on past 0.58 of the way forward and
/// back below 0.42.
export const COMMIT_FORWARD = 0.58;
export const COMMIT_BACK = 0.42;
/// Input quiet time before the position snaps to the nearest title.
export const SNAP_IDLE_MS = 150;
/// Pointer rest on a settled title before its details reveal.
export const REVEAL_DELAY_MS = 180;
/// Largest pointer parallax (radians): 1.5°.
export const MAX_PARALLAX = (1.5 * Math.PI) / 180;

/// Plane sizes in scene units. A portrait poster fills about 70% of the stage
/// height (spec: 64–76%); a live surface is 16:9 and reads at ~800 × 450 px on
/// a 1440 × 900 window.
export const PLANE: Record<OrbitShape, { width: number; height: number }> = {
  portrait: { width: 2.27, height: 3.4 },
  landscape: { width: 4.6, height: 2.5875 },
};

export interface OrbitPose {
  x: number;
  y: number;
  z: number;
  /// Rotation about the vertical axis, toward the camera.
  yaw: number;
  /// 0..1, how present the title is (fades passed and far titles).
  opacity: number;
  /// 0..1, artwork brightness: quiet peripherals, sharp focus.
  light: number;
  visible: boolean;
}

function smoothstep(edge0: number, edge1: number, value: number) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/// Where a title appears in the focal plane (projected x), by distance. The
/// spread grows faster than perspective shrinks it, so far titles keep
/// moving toward the edges instead of collapsing behind the focus.
function projectedSpread(distance: number, aspect: number, shape: OrbitShape) {
  // Half the visible width at the focal plane, at this aspect.
  const halfWidth = Math.tan(((FOV / 2) * Math.PI) / 180) * CAMERA_Z * aspect;
  const near = shape === "landscape" ? 0.66 : 0.5;
  const first = halfWidth * near;
  if (distance <= 1) return first * smoothstep(0, 1, distance);
  return first + (halfWidth * 0.98 - first) * Math.min(1, (distance - 1) / 3);
}

/// The pose of title `index` when the camera is at continuous position `p`.
/// `aspect` is the stage's width / height.
export function orbitPose(
  index: number,
  p: number,
  aspect = 1.74,
  shape: OrbitShape = "portrait"
): OrbitPose {
  const d = index - p;
  const distance = Math.abs(d);
  const side = index % 2 === 0 ? -1 : 1;
  let x: number;
  let z: number;
  let opacity: number;
  if (d >= 0) {
    z = -d * DEPTH;
    // Unproject the wanted focal-plane spread back to this depth.
    x = (side * projectedSpread(d, aspect, shape) * (CAMERA_Z - z)) / CAMERA_Z;
    opacity = d <= 1 ? 1 : Math.max(0.28, 1 - (d - 1) * 0.2);
  } else {
    // Passed: slide out to its side and fade before reaching the camera.
    const t = Math.min(1, -d);
    z = -d * DEPTH * 0.55;
    x = side * projectedSpread(Math.min(1, -d), aspect, shape) * (1 + t * 1.6);
    opacity = Math.max(0, 1 - t / 0.85);
  }
  const yaw = Math.max(-MAX_YAW, Math.min(MAX_YAW, Math.atan2(-x, CAMERA_Z - z)));
  const light = 0.5 + 0.5 * (1 - Math.min(1, distance));
  return {
    x,
    y: 0,
    z,
    yaw,
    opacity,
    light,
    visible: d > -1 && d < WINDOW_AHEAD + 0.6 && opacity > 0.001,
  };
}

/// The committed title for position `p`, given the current one: it moves only
/// once `p` is well past the halfway point (no flicker at boundaries).
export function commitIndex(p: number, current: number, count: number): number {
  if (count <= 0) return 0;
  let next = Math.min(count - 1, Math.max(0, current));
  while (next < count - 1 && p > next + COMMIT_FORWARD) next += 1;
  while (next > 0 && p < next - 1 + COMMIT_BACK) next -= 1;
  return next;
}

/// Indices rendered around a position (`[first, last]`, inclusive).
export interface OrbitWindow {
  /// First and last index drawn (two behind, four ahead of the focus).
  first: number;
  last: number;
  /// Indices whose artwork is fetched ahead of the camera (may be empty).
  preload: number[];
}

export function orbitWindow(active: number, count: number): OrbitWindow {
  if (count <= 0) return { first: 0, last: -1, preload: [] };
  const focus = Math.min(Math.max(0, active), count - 1);
  const last = Math.min(count - 1, focus + WINDOW_AHEAD);
  const preload: number[] = [];
  for (let index = last + 1; index <= Math.min(count - 1, last + PRELOAD_AHEAD); index++) {
    preload.push(index);
  }
  return { first: Math.max(0, focus - WINDOW_BEHIND), last, preload };
}

/// Frame-rate independent damping toward a target.
export function damp(current: number, target: number, dt: number, rate = 8): number {
  return current + (target - current) * (1 - Math.exp(-Math.max(0, dt) * rate));
}
