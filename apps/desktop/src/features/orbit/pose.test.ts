import { describe, expect, it } from "vitest";

import { CAMERA_Z, MAX_YAW, commitIndex, damp, orbitPose, orbitWindow } from "./pose";

describe("orbitPose", () => {
  it("puts the focused title centred, level and facing the camera", () => {
    const pose = orbitPose(3, 3);
    expect(pose).toMatchObject({ x: 0, y: 0, z: -0, yaw: -0, opacity: 1, light: 1, visible: true });
  });

  it("recedes upcoming titles along depth and fans them to alternating sides", () => {
    const next = orbitPose(4, 3);
    const after = orbitPose(5, 3);
    expect(next.z).toBeLessThan(0);
    expect(after.z).toBeLessThan(next.z);
    expect(Math.sign(next.x)).not.toBe(Math.sign(after.x));
  });

  it("spreads far titles further out on screen instead of stacking them behind the focus", () => {
    const projected = (index: number) => {
      const pose = orbitPose(index, 0);
      return Math.abs((pose.x * CAMERA_Z) / (CAMERA_Z - pose.z));
    };
    expect(projected(2)).toBeGreaterThan(projected(1));
    expect(projected(4)).toBeGreaterThan(projected(2));
  });

  it("turns side titles toward the camera, never beyond 22°", () => {
    for (let index = 1; index < 6; index++) {
      const pose = orbitPose(index, 0, 3);
      expect(Math.abs(pose.yaw)).toBeLessThanOrEqual(MAX_YAW + 1e-9);
      expect(Math.sign(pose.yaw)).toBe(-Math.sign(pose.x));
    }
  });

  it("fades passed titles out before they reach the near plane", () => {
    const passing = orbitPose(2, 2.5);
    expect(passing.opacity).toBeGreaterThan(0);
    expect(passing.opacity).toBeLessThan(1);
    expect(passing.z).toBeLessThan(CAMERA_Z - 1);
    const gone = orbitPose(2, 3);
    expect(gone.opacity).toBe(0);
    expect(gone.visible).toBe(false);
  });

  it("quiets peripheral artwork", () => {
    expect(orbitPose(1, 0).light).toBeLessThan(orbitPose(0, 0).light);
  });
});

describe("commitIndex", () => {
  it("commits forward only past 0.58 and back only below 0.42", () => {
    expect(commitIndex(0.55, 0, 10)).toBe(0);
    expect(commitIndex(0.6, 0, 10)).toBe(1);
    expect(commitIndex(0.45, 1, 10)).toBe(1);
    expect(commitIndex(0.4, 1, 10)).toBe(0);
  });

  it("follows large jumps and clamps to the catalog", () => {
    expect(commitIndex(7.9, 0, 10)).toBe(8);
    expect(commitIndex(42, 3, 10)).toBe(9);
    expect(commitIndex(-3, 5, 10)).toBe(0);
    expect(commitIndex(0, 0, 0)).toBe(0);
  });
});

describe("orbitWindow", () => {
  it("draws two behind and four ahead, and preloads the next two", () => {
    expect(orbitWindow(5, 20)).toEqual({ first: 3, last: 9, preload: [10, 11] });
  });

  it("draws every title of a small catalog", () => {
    expect(orbitWindow(0, 1)).toEqual({ first: 0, last: 0, preload: [] });
    expect(orbitWindow(0, 2)).toEqual({ first: 0, last: 1, preload: [] });
    expect(orbitWindow(0, 5)).toEqual({ first: 0, last: 4, preload: [] });
    expect(orbitWindow(3, 7)).toEqual({ first: 1, last: 6, preload: [] });
  });

  it("is empty without titles", () => {
    expect(orbitWindow(0, 0)).toEqual({ first: 0, last: -1, preload: [] });
  });
});

describe("damp", () => {
  it("is frame-rate independent", () => {
    const once = damp(0, 1, 1 / 30);
    const twice = damp(damp(0, 1, 1 / 60), 1, 1 / 60);
    expect(once).toBeCloseTo(twice, 10);
    expect(damp(0, 1, -1)).toBe(0);
  });
});
