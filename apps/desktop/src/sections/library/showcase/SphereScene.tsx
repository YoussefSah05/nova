//! The My Universe sphere: saved channels or titles as lit WebGL planets
//! around a gold-lined core, with a ring and a star field. Lazily imported,
//! so three.js only loads when someone picks the Sphere view.
//!
//! The scene is built once per list; selection, hover, pause and reduced
//! motion reach the render loop through refs, so React renders never rebuild
//! GPU resources. Rendering stops while the screen is hidden or off screen.

import { useEffect, useRef } from "react";
import * as THREE from "three";

import { artworkSrc } from "@/lib/artwork";
import { sampleLogoTone, type LogoTone } from "@/lib/logoTone";
import { initials } from "./model";

export interface Planet {
  key: string;
  label: string;
  imageUrl: string | null;
}

export interface SphereSceneProps {
  kind: "channel" | "title";
  planets: Planet[];
  active: number;
  paused: boolean;
  reduceMotion: boolean;
  running: boolean;
  onSelect: (index: number) => void;
  onFailure: () => void;
}

const STARLIGHT = 0xffc18a;

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function canvasTexture(c: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

async function tryImage(src: string): Promise<HTMLImageElement | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.decoding = "async";
  img.src = src;
  try {
    await img.decode();
    return img;
  } catch {
    return null;
  }
}

/// Through Nova's artwork cache first, then the original URL.
async function loadImage(url: string | null): Promise<HTMLImageElement | null> {
  if (!url) return null;
  const cached = artworkSrc(url);
  return (await tryImage(cached)) ?? (cached === url ? null : await tryImage(url));
}

function glowTexture(inner: string, outer: string) {
  const c = canvas(256, 256);
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  r.addColorStop(0, inner);
  r.addColorStop(1, outer);
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  return canvasTexture(c);
}

function fresnel(color: number, power: number, strength: number) {
  return new THREE.ShaderMaterial({
    uniforms: {
      c: { value: new THREE.Color(color) },
      p: { value: power },
      k: { value: strength },
    },
    vertexShader:
      "varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }",
    fragmentShader:
      "uniform vec3 c; uniform float p; uniform float k; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), p); gl_FragColor = vec4(c, clamp(f * k, 0.0, 1.0)); }",
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

function coreTexture() {
  const c = canvas(2048, 1024);
  const g = c.getContext("2d")!;
  const bg = g.createLinearGradient(0, 0, 0, 1024);
  bg.addColorStop(0, "#1d1a22");
  bg.addColorStop(0.5, "#131219");
  bg.addColorStop(1, "#0a0a0f");
  g.fillStyle = bg;
  g.fillRect(0, 0, 2048, 1024);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(255,193,138,${(Math.random() * 0.06).toFixed(3)})`;
    g.fillRect(Math.random() * 2048, Math.random() * 1024, 2, 2);
  }
  g.strokeStyle = "#ffc18a";
  g.lineWidth = 1.6;
  for (let k = 1; k < 12; k++) {
    g.globalAlpha = k === 6 ? 0.9 : 0.32;
    g.beginPath();
    g.moveTo(0, (k * 1024) / 12);
    g.lineTo(2048, (k * 1024) / 12);
    g.stroke();
  }
  for (let k = 0; k < 24; k++) {
    g.globalAlpha = 0.26;
    g.beginPath();
    g.moveTo((k * 2048) / 24, 0);
    g.lineTo((k * 2048) / 24, 1024);
    g.stroke();
  }
  g.globalAlpha = 1;
  return canvasTexture(c);
}

function ringTexture(inner: number) {
  const c = canvas(1024, 1024);
  const g = c.getContext("2d")!;
  const r0 = inner * 512;
  for (let r = r0; r < 511; r += 1) {
    const t = (r - r0) / (511 - r0);
    const band = 0.25 + 0.75 * Math.abs(Math.sin(t * 23) * Math.sin(t * 7 + 1.3)) ** 1.4;
    const edge = Math.sin(Math.PI * t) ** 0.8;
    g.strokeStyle = `rgba(255,${Math.round(193 + 30 * t)},${Math.round(138 + 60 * t)},${(band * edge * 0.3).toFixed(3)})`;
    g.lineWidth = 1.3;
    g.beginPath();
    g.arc(512, 512, r, 0, Math.PI * 2);
    g.stroke();
  }
  return canvasTexture(c);
}

/// The colours of a CSS gradient (`linear-gradient(135deg, #a, #b)`).
function gradientStops(css: string): string[] {
  return css.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi) ?? [];
}

function monogram(g: CanvasRenderingContext2D, label: string, cx: number, cy: number, ink: string) {
  g.fillStyle = ink;
  g.font = "300 150px -apple-system, 'SF Pro Display', 'Helvetica Neue', sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(initials(label), cx, cy);
}

/// A channel planet: the logo on the side facing the camera (u = 0.25), on a
/// surface chosen from the logo's tone, or a monogram without one.
function channelTexture(img: HTMLImageElement | null, tone: LogoTone | null, label: string) {
  const c = canvas(1024, 512);
  const g = c.getContext("2d")!;
  const mode = img ? (tone?.mode ?? "light") : "none";
  const stops = tone ? gradientStops(tone.background) : [];
  const bg = g.createLinearGradient(0, 0, 0, 512);
  if ((mode === "fill" || mode === "tint") && stops.length > 0) {
    bg.addColorStop(0, stops[0]);
    bg.addColorStop(1, stops[stops.length - 1]);
  } else if (mode === "none") {
    bg.addColorStop(0, "#2a2630");
    bg.addColorStop(1, "#121118");
  } else {
    bg.addColorStop(0, "#fffdf8");
    bg.addColorStop(0.55, "#efebe4");
    bg.addColorStop(1, "#d4cdc2");
  }
  g.fillStyle = bg;
  g.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 5000; i++) {
    g.fillStyle = `rgba(120,100,80,${(Math.random() * 0.04).toFixed(3)})`;
    g.fillRect(Math.random() * 1024, Math.random() * 512, 2, 2);
  }
  g.fillStyle = "rgba(255,193,138,0.35)";
  g.fillRect(0, 356, 1024, 3);
  if (img && mode === "cover") {
    const s = Math.max(1024 / img.width, 512 / img.height);
    g.drawImage(img, 256 - (img.width * s) / 4, 0, (img.width * s) / 2, 512);
  } else if (img) {
    const s = Math.min(330 / img.width, 190 / img.height);
    g.drawImage(
      img,
      256 - (img.width * s) / 2,
      246 - (img.height * s) / 2,
      img.width * s,
      img.height * s
    );
  } else {
    monogram(g, label, 256, 250, "#ffc18a");
  }
  return canvasTexture(c);
}

/// A title planet: the backdrop wrapped once facing the camera and mirrored
/// on the far side, so there is no seam.
function titleTexture(img: HTMLImageElement | null, label: string) {
  const c = canvas(2048, 1024);
  const g = c.getContext("2d")!;
  g.fillStyle = "#14161f";
  g.fillRect(0, 0, 2048, 1024);
  if (img) {
    const s = Math.max(1024 / img.width, 1024 / img.height);
    const w = img.width * s;
    const h = img.height * s;
    g.drawImage(img, 512 - w / 2, 512 - h / 2, w, h);
    g.save();
    g.translate(2048, 0);
    g.scale(-1, 1);
    g.drawImage(img, 512 - w / 2, 512 - h / 2, w, h);
    g.restore();
  } else {
    monogram(g, label, 512, 512, "#ffc18a");
  }
  return canvasTexture(c);
}

function fibonacci(n: number) {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - ((i + 0.5) * 2) / n;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.39996;
    out.push(new THREE.Vector3(Math.cos(a) * r, y * 0.72, Math.sin(a) * r));
  }
  return out;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export default function SphereScene(props: SphereSceneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const live = useRef(props);
  live.current = props;
  /// Set by the scene: turn the system so planet `i` faces the camera.
  const focusRef = useRef<((i: number) => void) | null>(null);
  const planetKeys = props.planets.map((p) => p.key).join("|");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const film = live.current.kind === "title";
    const items = live.current.planets;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      live.current.onFailure();
      return;
    }
    let disposed = false;
    const disposables: { dispose: () => void }[] = [];
    const keep = <T extends { dispose: () => void }>(d: T) => {
      disposables.push(d);
      return d;
    };
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    const el = renderer.domElement;
    el.className = "universe-sphere-canvas";
    host.appendChild(el);
    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x06070b, 11, 21);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 300);
    camera.position.set(0, 0.9, 13.5);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.HemisphereLight(0xc9d0ff, 0x1a0f08, 0.5));
    const key = new THREE.DirectionalLight(0xfff0e0, 2.6);
    key.position.set(-7, 6, 9);
    scene.add(key);
    const rim = new THREE.DirectionalLight(STARLIGHT, 2.4);
    rim.position.set(8, -1, -7);
    scene.add(rim);

    const starCount = 2200;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const r = 45 + Math.random() * 60;
      const s = Math.sqrt(1 - u * u);
      starPos[i * 3] = Math.cos(a) * s * r;
      starPos[i * 3 + 1] = u * r;
      starPos[i * 3 + 2] = Math.sin(a) * s * r - 20;
    }
    const starGeo = keep(new THREE.BufferGeometry());
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(
      starGeo,
      keep(
        new THREE.PointsMaterial({
          size: 0.2,
          color: 0xfff4ea,
          map: keep(glowTexture("rgba(255,255,255,1)", "rgba(255,255,255,0)")),
          transparent: true,
          opacity: film ? 0.55 : 0.9,
          depthWrite: false,
          fog: false,
        })
      )
    );
    scene.add(stars);

    const n = items.length;
    const coreR = film ? 1.05 : 1.2;
    const radius = n > 10 ? 3.6 : 3.3;
    const planetR = film ? (n > 10 ? 0.66 : 0.78) : n > 10 ? 0.52 : 0.6;

    const universe = new THREE.Group();
    scene.add(universe);
    universe.add(new THREE.PointLight(0xffb070, 26, 12, 2));

    const coreTex = keep(coreTexture());
    coreTex.anisotropy = maxAniso;
    const core = new THREE.Mesh(
      keep(new THREE.SphereGeometry(coreR, 128, 96)),
      keep(
        new THREE.MeshPhysicalMaterial({
          map: coreTex,
          emissiveMap: coreTex,
          emissive: new THREE.Color(STARLIGHT),
          emissiveIntensity: 0.6,
          roughness: 0.34,
          metalness: 0.15,
          clearcoat: 1,
          clearcoatRoughness: 0.16,
        })
      )
    );
    universe.add(core);
    universe.add(
      new THREE.Mesh(
        keep(new THREE.SphereGeometry(coreR * 1.04, 96, 64)),
        keep(fresnel(STARLIGHT, 2.4, 1.3))
      )
    );
    const coreGlow = new THREE.Sprite(
      keep(
        new THREE.SpriteMaterial({
          map: keep(glowTexture("rgba(255,193,138,0.5)", "rgba(255,193,138,0)")),
          blending: THREE.AdditiveBlending,
          transparent: true,
          depthWrite: false,
          fog: false,
        })
      )
    );
    coreGlow.scale.setScalar(coreR * 5.2);
    universe.add(coreGlow);

    const ringInner = coreR * 1.4;
    const ringOuter = radius * 1.28;
    const ring = new THREE.Mesh(
      keep(new THREE.RingGeometry(ringInner, ringOuter, 256, 1)),
      keep(
        new THREE.MeshBasicMaterial({
          map: keep(ringTexture(ringInner / ringOuter)),
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      )
    );
    ring.rotation.set(-Math.PI / 2 + 0.34, 0.2, 0);
    universe.add(ring);

    const points = fibonacci(n);
    const planetGeo = keep(new THREE.SphereGeometry(planetR, 96, 64));
    const atmoGeo = keep(new THREE.SphereGeometry(planetR * 1.06, 64, 48));
    const atmoMat = keep(fresnel(film ? 0xffd9b8 : 0xffffff, 3, film ? 0.7 : 0.5));
    const planets = items.map((item, i) => {
      const base = points[i];
      const holder = new THREE.Group();
      holder.position.copy(base).multiplyScalar(radius);
      universe.add(holder);
      const mat = keep(
        new THREE.MeshPhysicalMaterial({
          color: film ? 0x1a1c26 : 0xf3efe8,
          roughness: film ? 0.55 : 0.38,
          metalness: 0,
          clearcoat: film ? 0.45 : 0.85,
          clearcoatRoughness: 0.22,
        })
      );
      const mesh = new THREE.Mesh(planetGeo, mat);
      mesh.userData.index = i;
      holder.add(mesh);
      holder.add(new THREE.Mesh(atmoGeo, atmoMat));
      void (async () => {
        const img = await loadImage(item.imageUrl);
        const tone =
          !film && img && item.imageUrl
            ? await sampleLogoTone(item.imageUrl).catch(() => null)
            : null;
        if (disposed) return;
        const tex = keep(
          film ? titleTexture(img, item.label) : channelTexture(img, tone, item.label)
        );
        tex.anisotropy = maxAniso;
        mat.map = tex;
        mat.color.set(0xffffff);
        mat.needsUpdate = true;
      })();
      return { holder, mesh, base, scale: 1, phase: i * 1.7 };
    });

    const halo = new THREE.Mesh(
      keep(new THREE.RingGeometry(1, 1.04, 160)),
      keep(
        new THREE.MeshBasicMaterial({
          color: STARLIGHT,
          transparent: true,
          opacity: 0.95,
          side: THREE.DoubleSide,
          depthWrite: false,
          fog: false,
        })
      )
    );
    scene.add(halo);
    const haloGlow = new THREE.Sprite(
      keep(
        new THREE.SpriteMaterial({
          map: keep(glowTexture("rgba(255,193,138,0.55)", "rgba(255,193,138,0)")),
          blending: THREE.AdditiveBlending,
          transparent: true,
          depthWrite: false,
          fog: false,
        })
      )
    );
    scene.add(haloGlow);

    // Size and layout: the system sits right of centre on wide stages, where
    // the details panel takes the left.
    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      const halfW = Math.tan(THREE.MathUtils.degToRad(17)) * 13.5 * camera.aspect;
      universe.position.x = w >= 900 ? halfW * 0.3 : 0;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    let yaw = 0.5;
    let pitch = 0.2;
    let vy = 0;
    let vp = 0;
    let target: { yaw: number; pitch: number } | null = null;
    let down: { x: number; y: number } | null = null;
    let moved = 0;
    let hover = -1;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const meshes = planets.map((p) => p.mesh);
    const pick = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObjects(meshes, false)[0];
      return hit ? (hit.object.userData.index as number) : -1;
    };
    const focus = (i: number) => {
      const p = planets[i]?.base;
      if (!p) return;
      const ty = Math.atan2(-p.x, p.z);
      const zz = -p.x * Math.sin(ty) + p.z * Math.cos(ty);
      let ny = ty;
      while (ny - yaw > Math.PI) ny -= Math.PI * 2;
      while (yaw - ny > Math.PI) ny += Math.PI * 2;
      target = { yaw: ny, pitch: clamp(Math.atan2(p.y, zz), -0.9, 0.9) };
      vy = 0;
      vp = 0;
    };
    focusRef.current = focus;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
      moved = 0;
      target = null;
      el.setPointerCapture?.(e.pointerId);
      el.style.cursor = "grabbing";
    };
    const onMove = (e: PointerEvent) => {
      if (down) {
        const dx = e.clientX - down.x;
        const dy = e.clientY - down.y;
        down = { x: e.clientX, y: e.clientY };
        moved += Math.abs(dx) + Math.abs(dy);
        vy = dx * 0.0055;
        vp = dy * 0.0045;
        yaw += vy;
        pitch = clamp(pitch + vp, -0.9, 0.9);
        return;
      }
      const h = pick(e);
      if (h !== hover) {
        hover = h;
        el.style.cursor = h >= 0 ? "pointer" : "grab";
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!down) return;
      down = null;
      el.style.cursor = hover >= 0 ? "pointer" : "grab";
      if (moved < 6) {
        const h = pick(e);
        if (h >= 0) live.current.onSelect(h);
      }
    };
    const onLeave = () => {
      hover = -1;
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("pointerleave", onLeave);

    // Pause while off screen.
    let visible = true;
    const io = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
    });
    io.observe(host);

    const tmp = new THREE.Vector3();
    const toCam = new THREE.Vector3();
    let last = performance.now();
    let t = 0;
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const state = live.current;
      if (!state.running || !visible || document.hidden) return;
      t += dt;
      const reduce = state.reduceMotion;
      if (!down) {
        if (target) {
          const k = reduce ? 1 : Math.min(1, dt * 4.5);
          yaw += (target.yaw - yaw) * k;
          pitch += (target.pitch - pitch) * k;
          if (Math.abs(target.yaw - yaw) < 0.0005 && Math.abs(target.pitch - pitch) < 0.0005)
            target = null;
        } else {
          yaw += vy;
          pitch = clamp(pitch + vp, -0.9, 0.9);
          vy *= 0.94;
          vp *= 0.9;
          if (!state.paused && !reduce) yaw += dt * 0.12;
        }
      }
      universe.rotation.set(pitch, yaw, 0);
      core.rotation.y = reduce ? 0 : t * 0.05;
      stars.rotation.set(pitch * 0.05, yaw * 0.08, 0);
      const active = clamp(state.active, 0, planets.length - 1);
      planets.forEach((pl, i) => {
        const goal = i === active ? 1.3 : i === hover ? 1.12 : 1;
        pl.scale += (goal - pl.scale) * (reduce ? 1 : Math.min(1, dt * 8));
        pl.holder.scale.setScalar(pl.scale);
        pl.holder.lookAt(camera.position);
        pl.mesh.rotation.y = reduce ? 0 : Math.sin(t * 0.5 + pl.phase) * 0.45;
      });
      const sel = planets[active];
      if (sel) {
        sel.holder.getWorldPosition(tmp);
        halo.position.copy(tmp);
        halo.lookAt(camera.position);
        halo.scale.setScalar(planetR * sel.scale * 1.22);
        toCam.copy(camera.position).sub(tmp).normalize();
        haloGlow.position.copy(tmp).addScaledVector(toCam, -planetR * 1.4);
        haloGlow.scale.setScalar(planetR * sel.scale * 4.4);
      }
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);
    focus(clamp(live.current.active, 0, n - 1));

    const onLost = (e: Event) => {
      e.preventDefault();
      live.current.onFailure();
    };
    el.addEventListener("webglcontextlost", onLost);

    return () => {
      disposed = true;
      focusRef.current = null;
      cancelAnimationFrame(raf);
      observer.disconnect();
      io.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("webglcontextlost", onLost);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      el.remove();
    };
    // The scene is rebuilt only when the set of planets changes.
  }, [planetKeys, props.kind]);

  // A new selection (click, keys, buttons) turns that planet to the front.
  useEffect(() => {
    focusRef.current?.(props.active);
  }, [props.active]);

  return <div ref={hostRef} className="universe-sphere-host" />;
}
