// The setting's marker found by its colour: pure, pixels in, numbers out. A
// marker is magenta by hue and saturation, so a face in shade keeps its
// colour while a dark corner, a pale pink reflection and grey do not. Its
// pieces split by something in front (a lever bar) are joined back when
// their edges line up; any other shape large enough leaves it ambiguous.

import {
  type LabelledComponent,
  labelComponents,
  type PixelRect,
  type RgbaImage,
} from "@/domain/qc-pixels";

// Degrees; magenta is 300. An image model's matte magenta leans toward
// raspberry (about 335 to 340 in generated settings); red (about 357) stays
// out.
export const MARKER_HUE = { from: 285, to: 345 } as const;
// (max - min) / max.
export const MIN_SATURATION = 0.45;
// max - min, 0..255.
export const MIN_CHROMA = 48;
// Of the image's area, and at least 64 px.
export const NOISE_FLOOR = 0.0005;
const MIN_NOISE_PX = 64;
// A second shape this share of the marker's area makes it ambiguous.
export const AMBIGUOUS_SHARE = 0.25;
// Pieces of one marker: edges in line within this share of the group's
// extent (at least 3 px), and a gap of at most this share of the smaller
// extent across.
const ALIGN_SHARE = 0.06;
const MIN_ALIGN_PX = 3;
const MAX_GAP_SHARE = 0.6;

export class MarkerTimeout extends Error {
  constructor(message = "the marker's finder ran past its time") {
    super(message);
    this.name = "MarkerTimeout";
  }
}

type Point = [number, number];

export interface MarkerFinding {
  status: "found" | "missing" | "ambiguous" | "cut-off";
  // Other magenta shapes above the noise floor, left out of the marker.
  others: number;
  found?: {
    box: PixelRect;
    corners: { tl: Point; tr: Point; br: Point; bl: Point };
    areaPx: number;
    fill: number;
  };
  // width*height, 255 = visible marker; present only when found.
  mask?: Uint8Array;
}

export function isMarkerPixel(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  if (chroma < MIN_CHROMA || chroma / max < MIN_SATURATION) return false;
  let hue: number;
  if (max === r) hue = 60 * (((g - b) / chroma + 6) % 6);
  else if (max === g) hue = 60 * ((b - r) / chroma + 2);
  else hue = 60 * ((r - g) / chroma + 4);
  return hue >= MARKER_HUE.from && hue <= MARKER_HUE.to;
}

interface Edges {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const edgesOf = (c: PixelRect): Edges => ({
  x0: c.x,
  y0: c.y,
  x1: c.x + c.w - 1,
  y1: c.y + c.h - 1,
});

// A piece belongs to the group when, along one axis, both its edges line up
// with the group's and the gap between them across is small.
function joins(g: Edges, c: Edges): boolean {
  const gw = g.x1 - g.x0 + 1;
  const gh = g.y1 - g.y0 + 1;
  const cw = c.x1 - c.x0 + 1;
  const ch = c.y1 - c.y0 + 1;
  const tolX = Math.max(MIN_ALIGN_PX, ALIGN_SHARE * gw);
  const tolY = Math.max(MIN_ALIGN_PX, ALIGN_SHARE * gh);
  const gapY = Math.max(0, Math.max(c.y0, g.y0) - Math.min(c.y1, g.y1) - 1);
  const gapX = Math.max(0, Math.max(c.x0, g.x0) - Math.min(c.x1, g.x1) - 1);
  const stacked =
    Math.abs(c.x0 - g.x0) <= tolX &&
    Math.abs(c.x1 - g.x1) <= tolX &&
    gapY <= MAX_GAP_SHARE * Math.min(gh, ch);
  const sideBySide =
    Math.abs(c.y0 - g.y0) <= tolY &&
    Math.abs(c.y1 - g.y1) <= tolY &&
    gapX <= MAX_GAP_SHARE * Math.min(gw, cw);
  return stacked || sideBySide;
}

// The shoelace area of a quad.
function quadArea(p: Point[]): number {
  let twice = 0;
  for (let i = 0; i < p.length; i++) {
    const [x0, y0] = p[i];
    const [x1, y1] = p[(i + 1) % p.length];
    twice += x0 * y1 - x1 * y0;
  }
  return Math.abs(twice) / 2;
}

export function findMarker(
  img: RgbaImage,
  options: { deadline?: number; now?: () => number } = {},
): MarkerFinding {
  const { width: w, height: h, pixels: px } = img;
  const now = options.now ?? Date.now;
  const deadline = options.deadline;
  const check =
    deadline === undefined
      ? undefined
      : () => {
          if (now() > deadline) throw new MarkerTimeout();
        };

  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    check?.();
    for (let i = y * w; i < (y + 1) * w; i++) {
      if (isMarkerPixel(px[4 * i], px[4 * i + 1], px[4 * i + 2])) mask[i] = 1;
    }
  }
  const { labels, components } = labelComponents(mask, w, h, check);
  const floor = Math.max(MIN_NOISE_PX, NOISE_FLOOR * w * h);
  const candidates = components
    .filter((c) => c.area >= floor)
    .sort((a, b) => b.area - a.area);
  if (candidates.length === 0) return { status: "missing", others: 0 };

  const group: LabelledComponent[] = [candidates[0]];
  let edges = edgesOf(candidates[0]);
  let rest = candidates.slice(1);
  for (let merged = true; merged; ) {
    merged = false;
    for (const c of rest) {
      if (!joins(edges, edgesOf(c))) continue;
      group.push(c);
      const e = edgesOf(c);
      edges = {
        x0: Math.min(edges.x0, e.x0),
        y0: Math.min(edges.y0, e.y0),
        x1: Math.max(edges.x1, e.x1),
        y1: Math.max(edges.y1, e.y1),
      };
      rest = rest.filter((o) => o !== c);
      merged = true;
      break;
    }
  }
  const areaPx = group.reduce((n, c) => n + c.area, 0);
  const others = rest.length;
  if (rest.some((c) => c.area >= AMBIGUOUS_SHARE * areaPx)) {
    return { status: "ambiguous", others };
  }
  if (
    edges.x0 === 0 ||
    edges.y0 === 0 ||
    edges.x1 === w - 1 ||
    edges.y1 === h - 1
  ) {
    return { status: "cut-off", others };
  }

  const pick = (
    key: "tl" | "tr" | "br" | "bl",
    score: (p: Point) => number,
  ): Point =>
    group
      .map((c) => c.extremes[key])
      .reduce((best, p) => (score(p) > score(best) ? p : best));
  const tl = pick("tl", ([x, y]) => -(x + y));
  const tr = pick("tr", ([x, y]) => x - y);
  const br = pick("br", ([x, y]) => x + y);
  const bl = pick("bl", ([x, y]) => y - x);
  // Each corner pushed out half a pixel, so a whole marker fills its quad.
  const quad = quadArea([
    [tl[0] - 0.5, tl[1] - 0.5],
    [tr[0] + 0.5, tr[1] - 0.5],
    [br[0] + 0.5, br[1] + 0.5],
    [bl[0] - 0.5, bl[1] + 0.5],
  ]);
  const fill = quad > 0 ? Math.min(1, areaPx / quad) : 1;

  const ours = new Set(group.map((c) => c.label));
  const out = new Uint8Array(w * h);
  for (let y = edges.y0; y <= edges.y1; y++) {
    for (let i = y * w + edges.x0; i <= y * w + edges.x1; i++) {
      if (ours.has(labels[i])) out[i] = 255;
    }
  }
  return {
    status: "found",
    others,
    found: {
      box: {
        x: edges.x0,
        y: edges.y0,
        w: edges.x1 - edges.x0 + 1,
        h: edges.y1 - edges.y0 + 1,
      },
      corners: { tl, tr, br, bl },
      areaPx,
      fill,
    },
    mask: out,
  };
}
