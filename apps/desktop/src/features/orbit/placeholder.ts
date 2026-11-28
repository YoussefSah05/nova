//! Designed artwork for titles the playlist gives none (or whose artwork fails
//! to load): obsidian, a restrained tint picked from the title, one thin
//! orbital arc, the kind and the title typeset in the NOVA type scale. Drawn
//! once per title on a canvas; the WebGL planes use it as a texture, the CSS
//! renderers as an image, so every renderer shows the same card.

import { CanvasTexture, SRGBColorSpace } from "three";

import type { OrbitEntry } from "./entries";

type Shape = OrbitEntry["shape"];

/// Restrained tints: starlight, cool, violet, teal. Never live red.
const TINTS = ["255,193,138", "143,168,255", "180,156,255", "127,209,199"];
const SIZE: Record<Shape, [number, number]> = { portrait: [880, 1320], landscape: [1600, 900] };
const KIND_LABEL: Record<OrbitEntry["kind"], string> = {
  movie: "MOVIE",
  series: "SERIES",
  live: "LIVE TV",
};
const FONT = '-apple-system, "SF Pro Display", "Inter Variable", "Helvetica Neue", sans-serif';
const CAPACITY = 24;

interface PlaceholderInput {
  title: string;
  kind: OrbitEntry["kind"];
  shape: Shape;
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= width || !line) {
      line = next;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1);
    kept[maxLines - 1] = `${last.trimEnd()}…`;
    return kept;
  }
  return lines;
}

/// Draw the card for `input` onto a new canvas.
export function drawPlaceholder({ title, kind, shape }: PlaceholderInput): HTMLCanvasElement {
  const [width, height] = SIZE[shape];
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const seed = hash(title);
  const tint = TINTS[seed % TINTS.length];
  const unit = Math.min(width, height) / 600;

  // Obsidian body with a soft tinted light from one upper corner.
  const body = ctx.createLinearGradient(0, 0, 0, height);
  body.addColorStop(0, "#1a1d27");
  body.addColorStop(1, "#0b0c12");
  ctx.fillStyle = body;
  ctx.fillRect(0, 0, width, height);
  const lightX = seed & 1 ? width * 0.85 : width * 0.15;
  const light = ctx.createRadialGradient(
    lightX,
    height * 0.12,
    0,
    lightX,
    height * 0.12,
    width * 0.95
  );
  light.addColorStop(0, `rgba(${tint},0.28)`);
  light.addColorStop(1, `rgba(${tint},0)`);
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, width, height);

  // One thin orbital arc.
  ctx.save();
  ctx.translate(width / 2, height * (shape === "portrait" ? 0.4 : 0.46));
  ctx.rotate(((seed % 40) - 20) * (Math.PI / 180));
  const arc = ctx.createLinearGradient(-width * 0.6, 0, width * 0.6, 0);
  arc.addColorStop(0, `rgba(${tint},0)`);
  arc.addColorStop(0.7, `rgba(${tint},0.55)`);
  arc.addColorStop(1, `rgba(${tint},0)`);
  ctx.strokeStyle = arc;
  ctx.lineWidth = 1.6 * unit;
  ctx.beginPath();
  ctx.ellipse(0, 0, width * 0.62, height * 0.12, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Kind, wide-tracked, at the top.
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "rgba(182,184,194,0.85)";
  ctx.font = `600 ${Math.round(17 * unit)}px ${FONT}`;
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing =
    `${Math.round(6 * unit)}px`;
  ctx.fillText(KIND_LABEL[kind], width / 2, height * 0.1);

  // Title: light, wide-tracked capitals for short names, mixed case for long.
  const long = title.length > 26;
  const text = long ? title : title.toUpperCase();
  const fontSize = Math.round((long ? 46 : 54) * unit * (shape === "landscape" ? 1.05 : 1));
  ctx.font = `300 ${fontSize}px ${FONT}`;
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = long
    ? "0px"
    : `${Math.round(fontSize * 0.1)}px`;
  ctx.fillStyle = "#f5f3f0";
  const lines = wrap(ctx, text, width * 0.8, shape === "portrait" ? 4 : 2);
  const lineHeight = fontSize * 1.14;
  const blockBottom = height * (shape === "portrait" ? 0.86 : 0.84);
  lines.forEach((line, index) => {
    ctx.fillText(line, width / 2, blockBottom - (lines.length - 1 - index) * lineHeight);
  });
  return canvas;
}

const textures = new Map<string, CanvasTexture>();
const urls = new Map<string, string>();

const keyOf = (input: PlaceholderInput) => `${input.shape}:${input.kind}:${input.title}`;

/// A cached GPU texture of the card (oldest evicted past the cap).
export function placeholderTexture(input: PlaceholderInput): CanvasTexture {
  const key = keyOf(input);
  let texture = textures.get(key);
  if (texture) {
    textures.delete(key);
    textures.set(key, texture);
    return texture;
  }
  texture = new CanvasTexture(drawPlaceholder(input));
  texture.colorSpace = SRGBColorSpace;
  textures.set(key, texture);
  if (textures.size > CAPACITY) {
    const [oldest, stale] = textures.entries().next().value as [string, CanvasTexture];
    textures.delete(oldest);
    stale.dispose();
  }
  return texture;
}

/// The card as an image URL, for DOM renderers.
export function placeholderUrl(input: PlaceholderInput): string {
  const key = keyOf(input);
  let url = urls.get(key);
  if (!url) {
    url = drawPlaceholder(input).toDataURL("image/png");
    urls.set(key, url);
    if (urls.size > CAPACITY * 4) urls.delete(urls.keys().next().value as string);
  }
  return url;
}
