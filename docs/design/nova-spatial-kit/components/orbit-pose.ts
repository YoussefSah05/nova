/** Relative pose shared by CSS and future WebGL renderers; units are scene units. */
export function orbitPose(index: number, position: number) {
  const d = index - position;
  const distance = Math.abs(d);
  return { x: d * 2.65, y: 0, z: -distance * 1.8,
    yaw: -Math.max(-1, Math.min(1, d)) * Math.PI / 9,
    opacity: Math.max(0, 1 - distance * .19), visible: distance <= 4 };
}
export function damp(current: number, target: number, dt: number, rate = 8) {
  return current + (target - current) * (1 - Math.exp(-Math.max(0, dt) * rate));
}
