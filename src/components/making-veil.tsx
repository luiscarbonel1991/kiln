"use client";

import { useEffect, useRef } from "react";

const VERTEX = `attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;

// Bands of light bend slowly across the print, printed as a halftone: three
// inks on one screen, each a little out of step with the next, so their edges
// split into colour. Between the bands the print is shaded; where one passes,
// the take shows through.
const FRAGMENT = `
precision highp float;
uniform vec2 size;
uniform float time, cell;
uniform vec3 shade, light, inkA, inkB, inkC;

float band(vec2 p, float lag) {
  float t = time * .55 + lag;
  p += .34 * vec2(sin(p.y * 1.9 + t * .8), cos(p.x * 1.6 - t * .6));
  float a = .95 + .5 * sin(t * .23);
  float wave = .5 + .5 * sin(dot(p, vec2(cos(a), sin(a))) * 2.5 - t * 1.7);
  return smoothstep(.3, .95, wave);
}
float dotAt(vec2 g, vec2 offset) {
  g += offset;
  g.x += .5 * mod(floor(g.y), 2.);
  return 1. - smoothstep(.2, .34, length(fract(g) - .5));
}
void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 p = (px * 2. - size) / min(size.x, size.y);
  vec2 g = mat2(.966, .259, -.259, .966) * px / cell;
  vec3 on = vec3(band(p, -.34), band(p, 0.), band(p, .34));
  vec3 ink = vec3(
    dotAt(g, vec2(0.)),
    dotAt(g, vec2(.5, .33)),
    dotAt(g, vec2(0., .66))
  ) * on;
  vec2 edge = min(px, size - px) / min(size.x, size.y);
  float feather = smoothstep(0., .09, min(edge.x, edge.y));
  ink *= mix(.35, 1., feather);
  float lit = max(on.x, max(on.y, on.z));
  float cover = clamp(ink.x + ink.y + ink.z, 0., 1.);
  vec3 dots = (inkA * ink.x + inkB * ink.y + inkC * ink.z)
    / max(ink.x + ink.y + ink.z, .001);
  dots = mix(dots, light, .22 + .5 * min(on.x, on.z));
  float dark = mix(.5, .16, lit);
  float alpha = cover * .82;
  gl_FragColor = vec4(dots * alpha + shade * dark * (1. - alpha),
    alpha + dark * (1. - alpha));
}`;

// How long the veil keeps moving once the take is in, while it fades
// (making-print.css).
const FADE_MS = 900;
// The bands move slowly: half the frames look the same and cost half.
const FRAME_MS = 32;

// The screen is this many CSS pixels wide on a large print, finer on a card.
const cellFor = (width: number) => Math.min(6.5, Math.max(4.5, width / 90));

function tokenColour(el: Element, token: string): [number, number, number] {
  const probe = document.createElement("canvas").getContext("2d");
  if (!probe) return [1, 1, 1];
  probe.fillStyle = getComputedStyle(el).getPropertyValue(token).trim();
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

function painter(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl", { antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "p");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const at = (name: string) => gl.getUniformLocation(program, name);
  for (const [name, token] of [
    ["shade", "--foreground"],
    ["light", "--card"],
    ["inkA", "--primary"],
    ["inkB", "--prov-brand"],
    ["inkC", "--prov-image"],
  ] as const) {
    gl.uniform3fv(at(name), tokenColour(canvas, token));
  }
  const [size, time, cell] = [at("size"), at("time"), at("cell")];
  return (seconds: number) => {
    const { clientWidth, clientHeight } = canvas;
    // A frame that is not on show has no size: nothing to draw.
    if (clientWidth === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(clientWidth * dpr);
    const h = Math.round(clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    gl.uniform2f(size, w, h);
    gl.uniform1f(time, seconds);
    gl.uniform1f(cell, cellFor(clientWidth) * dpr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

function freeContext(canvas: HTMLCanvasElement) {
  canvas.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext();
}

// The light over a print while its take is made. Decoration only: without
// WebGL the blurred print under it says the same, and with reduced motion it
// is one still frame. Its canvas lives only while it is needed, since a
// browser keeps a handful of WebGL contexts for the whole page.
export function MakingVeil({ running }: { running: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!running || !host) return;
    const canvas = document.createElement("canvas");
    host.append(canvas);
    const draw = painter(canvas);
    if (!draw) {
      canvas.remove();
      return;
    }
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    let onScreen = true;
    const tick = (now: number) => {
      if (calm.matches) {
        draw(0);
        return;
      }
      if (now - last >= FRAME_MS) {
        last = now;
        draw(now / 1000);
      }
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      if (onScreen) frame = requestAnimationFrame(tick);
    };
    // A frame of the strip not on show, or scrolled away, draws nothing.
    const seen = new IntersectionObserver((entries) => {
      onScreen = entries.at(-1)?.isIntersecting ?? true;
      start();
    });
    const sized = new ResizeObserver(start);
    seen.observe(canvas);
    sized.observe(canvas);
    calm.addEventListener("change", start);
    const end = () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      sized.disconnect();
      calm.removeEventListener("change", start);
      freeContext(canvas);
      canvas.remove();
    };
    return () => {
      // It keeps moving while it fades; unmounted, there is nothing to fade.
      if (host.isConnected) setTimeout(end, FADE_MS);
      else end();
    };
  }, [running]);
  return <span ref={ref} aria-hidden className="making-veil" />;
}
