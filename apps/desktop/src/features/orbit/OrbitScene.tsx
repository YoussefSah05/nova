//! NOVA Orbit, WebGL renderer (R3F + Three). Lazily imported: it must never
//! enter the startup bundle. Artwork sits on rounded planes along the camera
//! path from `pose.ts`; every title, action and description stays in the DOM.
//!
//! Renders on demand: a frame is drawn only while something is still moving
//! toward its target, and none while the player is open or the screen hidden.

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { memo, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  AdditiveBlending,
  Color,
  DoubleSide,
  ShaderMaterial,
  type Mesh,
  type PerspectiveCamera,
  type Texture,
} from "three";

import { tmdbSized } from "@/lib/artwork";
import type { OrbitEntry } from "./entries";
import type { OrbitMotion } from "./motion";
import { CAMERA_Z, FOV, MAX_PARALLAX, PLANE, damp, orbitPose, orbitWindow } from "./pose";
import { placeholderTexture } from "./placeholderTexture";
import { acquirePosterTexture, preloadPosterTexture } from "./textures";

const OBSIDIAN = new Color("#161922");
const STARLIGHT = new Color("#ffc18a");
/// Converged when every damped value is this close to its target.
const EPSILON = 0.0005;

const PLANE_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/// Rounded rectangle with the artwork fitted inside ("contain": never
/// stretched or cropped), quiet-peripheral dimming and a warm rim light on
/// the focused title.
const PLANE_FRAGMENT = /* glsl */ `
  uniform sampler2D map;
  uniform float hasMap;
  uniform vec2 planeSize;
  uniform float radius;
  uniform float imageAspect;
  uniform float inset;
  uniform float opacity;
  uniform float light;
  uniform float rim;
  uniform vec3 base;
  uniform vec3 rimColor;
  varying vec2 vUv;

  float roundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    vec2 p = (vUv - 0.5) * planeSize;
    float d = roundedBox(p, planeSize * 0.5, radius);
    float aa = fwidth(d) * 1.2;
    float alpha = 1.0 - smoothstep(-aa, aa, d);
    if (alpha <= 0.0) discard;

    vec3 colour = base;
    if (hasMap > 0.5) {
      float planeAspect = planeSize.x / planeSize.y;
      vec2 fit = imageAspect > planeAspect
        ? vec2(1.0, planeAspect / imageAspect)
        : vec2(imageAspect / planeAspect, 1.0);
      fit *= 1.0 - inset * 2.0;
      vec2 uv = (vUv - 0.5) / fit + 0.5;
      if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
        vec4 texel = texture2D(map, uv);
        colour = mix(colour, texel.rgb, texel.a);
      }
    }
    colour *= light;
    float edge = 1.0 - smoothstep(0.0, 0.045, -d);
    colour += rim * edge * rimColor * 0.6;
    gl_FragColor = vec4(colour, alpha * opacity);
    #include <colorspace_fragment>
  }
`;

/// Soft light behind the focused title, tinted by its artwork (Aura).
const GLOW_FRAGMENT = /* glsl */ `
  uniform vec3 tint;
  uniform float strength;
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float falloff = 1.0 - smoothstep(0.15, 1.0, length(p * vec2(1.0, 0.85)));
    // Intensity rides in alpha: additive blending (src·α + dst) lights the
    // stage without making the canvas opaque over the DOM Aura behind it.
    gl_FragColor = vec4(tint, falloff * falloff * strength);
    #include <colorspace_fragment>
  }
`;

/// A thin orbital arc on the floor around the focused title: brightest in
/// front, fading behind. Decorative only; never a scroll track.
const ARC_FRAGMENT = /* glsl */ `
  uniform vec3 tint;
  uniform float strength;
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float line = 1.0 - smoothstep(0.0, 0.012, abs(r - 0.96));
    // The plane lies flat: its -y half faces the camera.
    float front = smoothstep(-0.2, 1.0, -p.y);
    gl_FragColor = vec4(tint, line * front * strength);
    #include <colorspace_fragment>
  }
`;

function planeMaterial(shape: OrbitEntry["shape"]) {
  const size = PLANE[shape];
  return new ShaderMaterial({
    vertexShader: PLANE_VERTEX,
    fragmentShader: PLANE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      map: { value: null },
      hasMap: { value: 0 },
      planeSize: { value: [size.width, size.height] },
      // 14px on a ~580px poster.
      radius: { value: size.height * 0.026 },
      imageAspect: { value: size.width / size.height },
      inset: { value: 0 },
      opacity: { value: 1 },
      light: { value: 1 },
      rim: { value: 0 },
      base: { value: OBSIDIAN },
      rimColor: { value: STARLIGHT },
    },
  });
}

function additiveMaterial(fragmentShader: string) {
  return new ShaderMaterial({
    vertexShader: PLANE_VERTEX,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { tint: { value: STARLIGHT.clone() }, strength: { value: 0 } },
  });
}

interface SceneProps {
  entries: OrbitEntry[];
  motion: MutableRefObject<OrbitMotion>;
  active: number;
  tint: string | null;
  onSelect: (index: number) => void;
  onHover: (index: number | null) => void;
}

/// The artwork URL a plane loads: TMDB images at a size that stays sharp on
/// a Retina stage, provider images as they are.
function planeUrl(entry: OrbitEntry): { url: string | null; logo: boolean } {
  if (entry.artUrl) {
    return {
      url: tmdbSized(entry.artUrl, entry.shape === "landscape" ? "w1280" : "w780"),
      logo: false,
    };
  }
  return { url: entry.logoUrl, logo: true };
}

const TitlePlane = memo(function TitlePlane({
  entry,
  index,
  motion,
  onSelect,
  onHover,
}: {
  entry: OrbitEntry;
  index: number;
  motion: MutableRefObject<OrbitMotion>;
  onSelect: (index: number) => void;
  onHover: (index: number | null) => void;
}) {
  const mesh = useRef<Mesh>(null);
  const { invalidate, size } = useThree();
  const material = useMemo(() => planeMaterial(entry.shape), [entry.shape]);
  const lift = useRef(0);
  const rim = useRef(0);
  const { url, logo } = planeUrl(entry);

  useEffect(() => () => material.dispose(), [material]);

  const { title, kind, shape } = entry;
  useEffect(() => {
    // Until (or unless) the artwork arrives, the plane shows the designed
    // card for this title, never a blank slab.
    const showPlaceholder = () => {
      const { width, height } = PLANE[shape];
      material.uniforms.map.value = placeholderTexture({ title, kind, shape });
      material.uniforms.hasMap.value = 1;
      material.uniforms.imageAspect.value = width / height;
      material.uniforms.inset.value = 0;
      invalidate();
    };
    showPlaceholder();
    if (!url) return;
    return acquirePosterTexture(url, (texture: Texture | null) => {
      if (!texture) {
        showPlaceholder();
        return;
      }
      const image = texture.image as { width?: number; height?: number } | undefined;
      material.uniforms.map.value = texture;
      material.uniforms.hasMap.value = 1;
      if (image?.width && image.height) {
        material.uniforms.imageAspect.value = image.width / image.height;
      }
      // A logo floats inside a dark surface instead of filling it.
      material.uniforms.inset.value = logo ? 0.22 : 0;
      invalidate();
    });
  }, [url, logo, material, invalidate, title, kind, shape]);

  useFrame((_, delta) => {
    const object = mesh.current;
    if (!object) return;
    const state = motion.current;
    const focused = state.active === index;
    const pose = orbitPose(
      index,
      state.current,
      size.width / Math.max(1, size.height),
      entry.shape
    );
    const hovered = state.hovered === index;
    const wantLift = focused && state.reveal ? 1 : hovered ? 0.45 : 0;
    const wantRim = focused ? 1 : 0;
    const dt = state.still ? 1 : delta;
    lift.current = damp(lift.current, wantLift, dt, 10);
    rim.current = damp(rim.current, wantRim, dt, 8);
    object.position.set(pose.x, pose.y, pose.z + lift.current * 0.35);
    object.rotation.set(0, pose.yaw, 0);
    const scale = 1 + lift.current * 0.03;
    object.scale.set(scale, scale, 1);
    object.visible = pose.visible;
    material.uniforms.opacity.value = pose.opacity;
    material.uniforms.light.value = Math.min(1, pose.light + lift.current * 0.12);
    material.uniforms.rim.value = rim.current;
    if (Math.abs(lift.current - wantLift) > EPSILON || Math.abs(rim.current - wantRim) > EPSILON) {
      invalidate();
    }
  });

  const { width, height } = PLANE[entry.shape];
  return (
    <mesh
      ref={mesh}
      material={material}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(index);
      }}
      onPointerOver={(event) => {
        event.stopPropagation();
        onHover(index);
      }}
      onPointerOut={() => onHover(null)}
    >
      <planeGeometry args={[width, height]} />
    </mesh>
  );
});

/// Glow and floor arc that follow the focused title.
function FocusLight({
  entries,
  motion,
  tint,
}: {
  entries: OrbitEntry[];
  motion: MutableRefObject<OrbitMotion>;
  tint: string | null;
}) {
  const glow = useRef<Mesh>(null);
  const arc = useRef<Mesh>(null);
  const { invalidate, size } = useThree();
  const glowMaterial = useMemo(() => additiveMaterial(GLOW_FRAGMENT), []);
  const arcMaterial = useMemo(() => additiveMaterial(ARC_FRAGMENT), []);
  const strength = useRef(0);

  useEffect(
    () => () => {
      glowMaterial.dispose();
      arcMaterial.dispose();
    },
    [glowMaterial, arcMaterial]
  );

  useEffect(() => {
    const colour = tint
      ? new Color(
          `rgb(${tint
            .split(",")
            .map((part) => part.trim())
            .join(",")})`
        )
      : STARLIGHT.clone();
    // Lean warm so a cold poster never turns the light blue-white.
    colour.lerp(STARLIGHT, 0.35);
    glowMaterial.uniforms.tint.value = colour;
    arcMaterial.uniforms.tint.value = colour.clone().lerp(STARLIGHT, 0.5);
    invalidate();
  }, [tint, glowMaterial, arcMaterial, invalidate]);

  useFrame((_, delta) => {
    const state = motion.current;
    const entry = entries[state.active];
    if (!entry || !glow.current || !arc.current) return;
    // Bright only when the title has settled at the focus.
    const settled = 1 - Math.min(1, Math.abs(state.current - state.active) * 2.5);
    const want = settled * (state.reveal ? 1 : 0.8);
    strength.current = damp(strength.current, want, state.still ? 1 : delta, 6);
    const pose = orbitPose(
      state.active,
      state.current,
      size.width / Math.max(1, size.height),
      entry.shape
    );
    const { width, height } = PLANE[entry.shape];
    glow.current.position.set(pose.x, pose.y, pose.z - 0.25);
    glow.current.scale.set(width * 2.1, height * 1.55, 1);
    glowMaterial.uniforms.strength.value = strength.current * 0.42;
    arc.current.position.set(pose.x, -height / 2 - 0.05, pose.z);
    // The ring hugs the surface: a portrait poster's ring is wider than the
    // poster, a wide broadcast surface's only slightly wider than itself.
    const ring = entry.shape === "portrait" ? width * 2.3 : width * 1.35;
    arc.current.scale.set(ring, ring * 0.46, 1);
    arcMaterial.uniforms.strength.value = strength.current * 0.75;
    if (Math.abs(strength.current - want) > EPSILON) invalidate();
  });

  return (
    <>
      <mesh ref={glow} material={glowMaterial} renderOrder={-2}>
        <planeGeometry args={[1, 1]} />
      </mesh>
      <mesh ref={arc} material={arcMaterial} rotation={[-Math.PI / 2, 0, 0]} renderOrder={-1}>
        <planeGeometry args={[1, 1]} />
      </mesh>
    </>
  );
}

/// Smooths the position, frames the focus (details reveal shifts it left)
/// and adds the small pointer parallax. The camera stays level.
function CameraRig({ motion }: { motion: MutableRefObject<OrbitMotion> }) {
  const { camera, size, invalidate } = useThree();
  const view = useRef({ x: 0, y: 0, yaw: 0, pitch: 0 });

  useFrame((_, delta) => {
    const state = motion.current;
    const dt = state.still ? 1 : delta;
    state.current = damp(state.current, state.target, dt, 8);
    if (Math.abs(state.current - state.target) < EPSILON) state.current = state.target;
    const v = view.current;
    v.x = damp(v.x, state.framing.x, dt, 7);
    v.y = damp(v.y, state.framing.y, dt, 7);
    v.yaw = damp(v.yaw, -state.pointer.x * MAX_PARALLAX, dt, 5);
    v.pitch = damp(v.pitch, -state.pointer.y * MAX_PARALLAX * 0.6, dt, 5);
    const perspective = camera as PerspectiveCamera;
    perspective.setViewOffset(
      size.width,
      size.height,
      -v.x * size.width,
      -v.y * size.height,
      size.width,
      size.height
    );
    perspective.rotation.set(v.pitch, v.yaw, 0);
    perspective.updateProjectionMatrix();
    const moving =
      state.current !== state.target ||
      Math.abs(v.x - state.framing.x) > EPSILON ||
      Math.abs(v.y - state.framing.y) > EPSILON ||
      Math.abs(v.yaw + state.pointer.x * MAX_PARALLAX) > EPSILON / 10 ||
      Math.abs(v.pitch + state.pointer.y * MAX_PARALLAX * 0.6) > EPSILON / 10;
    if (moving) invalidate();
  });
  return null;
}

function Scene({ entries, motion, active, tint, onSelect, onHover }: SceneProps) {
  const { invalidate } = useThree();
  useEffect(() => invalidate(), [active, entries, invalidate]);
  const { first, last, preload } = orbitWindow(active, entries.length);
  const drawn = entries.slice(first, last + 1);
  const preloadKey = preload.join(",");

  // Artwork just beyond the drawn window is fetched ahead of the camera.
  useEffect(() => {
    for (const index of preloadKey ? preloadKey.split(",").map(Number) : []) {
      const entry = entries[index];
      if (!entry) continue;
      const { url } = planeUrl(entry);
      if (url) preloadPosterTexture(url);
    }
  }, [entries, preloadKey]);

  return (
    <>
      <CameraRig motion={motion} />
      <FocusLight entries={entries} motion={motion} tint={tint} />
      {drawn.map((entry, offset) => (
        <TitlePlane
          key={entry.key}
          entry={entry}
          index={first + offset}
          motion={motion}
          onSelect={onSelect}
          onHover={onHover}
        />
      ))}
    </>
  );
}

export default function OrbitScene({
  paused,
  onReady,
  onFailure,
  ...props
}: SceneProps & {
  paused: boolean;
  onReady: (invalidate: () => void) => void;
  onFailure: () => void;
}) {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (lost) onFailure();
  }, [lost, onFailure]);
  return (
    <Canvas
      frameloop={paused ? "never" : "demand"}
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      camera={{ fov: FOV, near: 0.1, far: 60, position: [0, 0.18, CAMERA_Z] }}
      onCreated={({ invalidate, gl }) => {
        onReady(invalidate);
        gl.domElement.addEventListener("webglcontextlost", () => setLost(true), { once: true });
      }}
      onPointerMissed={() => props.onHover(null)}
      aria-hidden
    >
      <Scene {...props} />
    </Canvas>
  );
}
