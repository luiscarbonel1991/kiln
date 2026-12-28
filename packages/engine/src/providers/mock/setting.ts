import { Resvg } from "@resvg/resvg-js";
import { OPENAI_1K, OPENAI_2K } from "@/domain/image-size";
import type { ImageSize } from "@/domain/model-defaults";
import type { PixelRect } from "@/domain/qc-pixels";

// What a mock run draws for a frame's setting: a plain room in warm neutrals
// with one magenta marker at the asked proportions, a little above the
// middle, over a soft brown shadow. The real finder reads it, so every state
// of a setting can be walked without paying; KILN_MOCK_MARKER draws no
// marker, two, one running off the edge, or one the mount refuses. SVG art,
// not a component: its colours are the drawing's own.

export type MockMarker = "missing" | "two" | "edge" | "tilted" | "wide";

// Well past what a mount takes (domain/mount: TILT_MAX_DEG, ASPECT_OFF_MAX),
// so the finder's own error does not decide.
const TILT_DEG = 12;
const TOO_WIDE = 1.4;

// The room: no hue between 260 and 350 degrees, so only the marker reads as
// magenta.
const WALL_TOP = "#efe6d8";
const WALL_BOTTOM = "#e2d6c3";
const FLOOR = "#b9a183";
const BASEBOARD = "#f6f0e6";
const DOOR_FRAME = "#cdbfa8";
const POT = "#b8643f";
const SHADOW = "#5a4632";
// The marker, shaded from light to dark at hue 300.
const MARKER_LIGHT = "#ff1aff";
const MARKER_DARK = "#c400c4";

const STANDARD = {
  square: { width: 1024, height: 1024 },
  portrait: { width: 1024, height: 1536 },
  landscape: { width: 1536, height: 1024 },
};
const PORTRAIT = ["4:5", "2:3", "9:16", "3:4"];
const LANDSCAPE = ["5:4", "3:2", "16:9", "4:3"];

// The size a mock setting comes back at: GPT Image 2's 2K size for the
// aspect when 2K is asked, else its 1K size, else the standard sizes. The
// same for both providers' mocks.
export function mockSettingSize(model: { aspect?: string; size?: ImageSize }): {
  width: number;
  height: number;
} {
  const aspect = model.aspect ?? "1:1";
  const size =
    (model.size === "2k" ? OPENAI_2K[aspect] : undefined) ??
    OPENAI_1K[aspect] ??
    (PORTRAIT.includes(aspect)
      ? STANDARD.portrait
      : LANDSCAPE.includes(aspect)
        ? STANDARD.landscape
        : STANDARD.square);
  return { width: size.width, height: size.height };
}

export function drawMockSetting(input: {
  width: number;
  height: number;
  marker: { w: number; h: number };
  variant?: MockMarker;
}): { png: Uint8Array; drawn: PixelRect[] } {
  const { width: W, height: H, variant } = input;
  const across = Math.round(0.22 * W);
  const h = Math.min(
    Math.round((across * input.marker.h) / input.marker.w),
    Math.round(0.4 * H),
  );
  const w = variant === "wide" ? Math.round(TOO_WIDE * across) : across;
  const first: PixelRect = {
    x: variant === "edge" ? W - Math.round(w / 2) : Math.round(W / 2 - w / 2),
    y: Math.round(0.42 * H - h / 2),
    w,
    h,
  };
  const drawn: PixelRect[] =
    variant === "missing"
      ? []
      : variant === "two"
        ? [
            first,
            {
              x: Math.round(0.08 * W),
              y: Math.round(0.68 * H),
              w: Math.round(0.6 * w),
              h: Math.round(0.6 * h),
            },
          ]
        : [first];

  const floorY = Math.round(0.78 * H);
  const dx = Math.round(0.012 * W);
  const dy = Math.round(0.015 * H);
  const tilted = variant === "tilted";
  const marker = (r: PixelRect) => {
    const turn = tilted
      ? ` transform="rotate(${TILT_DEG} ${r.x + r.w / 2} ${r.y + r.h / 2})"`
      : "";
    return (
      `<g${turn}><rect x="${r.x + dx}" y="${r.y + dy}" width="${r.w}" height="${r.h}" fill="${SHADOW}" opacity="0.35" filter="url(#soft)"/>` +
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="url(#marker)"${tilted ? "" : ' shape-rendering="crispEdges"'}/></g>`
    );
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${WALL_TOP}"/><stop offset="1" stop-color="${WALL_BOTTOM}"/></linearGradient>
<linearGradient id="marker" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${MARKER_LIGHT}"/><stop offset="1" stop-color="${MARKER_DARK}"/></linearGradient>
<filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${(0.01 * W).toFixed(2)}"/></filter>
</defs>
<rect width="${W}" height="${H}" fill="url(#wall)"/>
<rect x="${Math.round(0.06 * W)}" y="${Math.round(0.12 * H)}" width="${Math.round(0.2 * W)}" height="${floorY - Math.round(0.12 * H)}" fill="none" stroke="${DOOR_FRAME}" stroke-width="${Math.max(4, Math.round(0.012 * W))}"/>
<rect y="${floorY}" width="${W}" height="${H - floorY}" fill="${FLOOR}"/>
<rect y="${floorY - Math.round(0.02 * H)}" width="${W}" height="${Math.round(0.02 * H)}" fill="${BASEBOARD}"/>
<path d="M ${Math.round(0.78 * W)} ${floorY - Math.round(0.1 * H)} h ${Math.round(0.1 * W)} l ${-Math.round(0.015 * W)} ${Math.round(0.1 * H)} h ${-Math.round(0.07 * W)} z" fill="${POT}"/>
${drawn.map(marker).join("\n")}
</svg>`;
  const png = new Resvg(svg).render().asPng();
  return { png: new Uint8Array(png), drawn };
}
