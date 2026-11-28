//! Nova's N mark in liquid metal: Paper Design's Liquid Logo shader
//! (vendor/liquid-logo, PolyForm Shield 1.0.0) run on the brand symbol.
//! WebGL2 only while effects are allowed; otherwise, and until the shader is
//! ready, the static mark shows. Runs a bounded number of seconds when `once`
//! is set (the launch sweep) and then holds its last frame.

import { useEffect, useRef, useState } from "react";

import symbolUrl from "@/assets/brand/nova-symbol.svg";
import { NovaMark } from "@/components/NovaLogo";
import { useEffectsAllowed } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { liquidFragSource } from "@/vendor/liquid-logo/liquidFrag";
import { parseLogoImage } from "@/vendor/liquid-logo/parseLogoImage";

const VERTEX = `#version 300 es
precision mediump float;
in vec2 a_position;
out vec2 vUv;
void main() {
  vUv = .5 * (a_position + 1.);
  gl_Position = vec4(a_position, 0.0, 1.0);
}`;

/// Paper's defaults, slowed for a calm brand moment.
const PARAMS = {
  patternScale: 2,
  refraction: 0.015,
  edge: 0.4,
  patternBlur: 0.005,
  liquid: 0.07,
  speed: 0.22,
};

let parsed: Promise<ImageData> | null = null;
function markImage(): Promise<ImageData> {
  parsed ??= parseLogoImage(symbolUrl).then((result) => result.imageData);
  return parsed;
}

function compile(gl: WebGL2RenderingContext, source: string, type: number) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function LiquidMark({
  size,
  once,
  label,
  className,
}: {
  size: number;
  /// Accessible name when the mark stands for the brand (otherwise decorative).
  label?: string;
  /// Stop after this many seconds (the launch sweep); omit to keep flowing.
  once?: number;
  className?: string;
}) {
  const allowed = useEffectsAllowed();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl2", {
      antialias: true,
      alpha: true,
      premultipliedAlpha: true,
    });
    if (!canvas || !gl) return;
    let frame = 0;
    let cancelled = false;
    let texture: WebGLTexture | null = null;
    let program: WebGLProgram | null = null;

    void markImage().then((image) => {
      if (cancelled) return;
      const vs = compile(gl, VERTEX, gl.VERTEX_SHADER);
      const fs = compile(gl, liquidFragSource, gl.FRAGMENT_SHADER);
      program = gl.createProgram();
      if (!vs || !fs || !program) return;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
      gl.useProgram(program);
      const u = (name: string) => gl.getUniformLocation(program!, name);

      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW
      );
      const position = gl.getAttribLocation(program, "a_position");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

      texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        image.width,
        image.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        image.data
      );
      gl.uniform1i(u("u_image_texture"), 0);

      const side = Math.round(size * devicePixelRatio);
      canvas.width = side;
      canvas.height = side;
      gl.viewport(0, 0, side, side);
      gl.uniform1f(u("u_ratio"), 1);
      gl.uniform1f(u("u_img_ratio"), image.width / image.height);
      gl.uniform1f(u("u_patternScale"), PARAMS.patternScale);
      gl.uniform1f(u("u_refraction"), PARAMS.refraction);
      gl.uniform1f(u("u_edge"), PARAMS.edge);
      gl.uniform1f(u("u_patternBlur"), PARAMS.patternBlur);
      gl.uniform1f(u("u_liquid"), PARAMS.liquid);
      const time = u("u_time");

      const start = performance.now();
      let last = start;
      let total = 0;
      const render = (now: number) => {
        total += (now - last) * PARAMS.speed;
        last = now;
        gl.uniform1f(time, total);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (once === undefined || now - start < once * 1000) {
          frame = requestAnimationFrame(render);
        }
      };
      frame = requestAnimationFrame(render);
      setReady(true);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (texture) gl.deleteTexture(texture);
      if (program) gl.deleteProgram(program);
      setReady(false);
    };
  }, [allowed, once, size]);

  return (
    <span
      className={cn("relative inline-grid place-items-center", className)}
      style={{ width: size, height: size }}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {!ready && <NovaMark size={size} />}
      {allowed && (
        <canvas
          ref={canvasRef}
          className={cn(
            "absolute inset-0 h-full w-full transition-opacity duration-700",
            ready ? "opacity-100" : "opacity-0"
          )}
        />
      )}
    </span>
  );
}
