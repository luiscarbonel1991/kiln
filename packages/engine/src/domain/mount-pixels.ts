// The mount's pixel pass: the light's gain, what fills the marker the product
// leaves uncovered, the contact shadow and the product laid over. Pure: the
// setting at the canvas size and the product's pixels in, counts out; the
// canvas is written in place. Decoding and resizing live outside the engine.

import { isMarkerPixel } from "@/domain/marker-pixels";
import {
  BAND_FILL_MAX,
  GAIN_RANGE,
  LIGHT_BRIGHTEST_SHARE,
  type MountFront,
  SLIVER,
} from "@/domain/mount";

export class MountTimeout extends Error {
  constructor(message = "the mount ran past its time") {
    super(message);
    this.name = "MountTimeout";
  }
}

// Three bytes a pixel.
export interface RgbImage {
  width: number;
  height: number;
  rgb: Uint8Array;
}

type Point = [number, number];

// The box of a mask's set pixels, inclusive; null when none is set.
function maskExtent(
  mask: Uint8Array,
  width: number,
  height: number,
  check?: () => void,
): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    check?.();
    for (let i = y * width, x = 0; x < width; x++, i++) {
      if (mask[i] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

// The marker's mask on the canvas, grown in place into the marker-coloured
// pixels touching it, one pixel a pass for up to `passes`: the setting is
// resized with Lanczos and its mask point by point, so the marker's edge on
// the canvas can fall a pixel or two outside.
export function growMask(
  canvas: RgbImage,
  mask: Uint8Array,
  passes: number,
): void {
  const { width, height, rgb } = canvas;
  const extent = maskExtent(mask, width, height);
  if (!extent) return;
  for (let pass = 0; pass < passes; pass++) {
    const next: number[] = [];
    const ya = Math.max(0, extent.y0 - pass);
    const yb = Math.min(height - 1, extent.y1 + pass);
    const xa = Math.max(0, extent.x0 - pass);
    const xb = Math.min(width - 1, extent.x1 + pass);
    for (let y = ya; y <= yb; y++) {
      for (let x = xa; x <= xb; x++) {
        const i = y * width + x;
        if (mask[i] === 0) continue;
        for (const [nx, ny] of [
          [x - 1, y],
          [x + 1, y],
          [x, y - 1],
          [x, y + 1],
        ]) {
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (mask[j] !== 0) continue;
          if (isMarkerPixel(rgb[3 * j], rgb[3 * j + 1], rgb[3 * j + 2])) {
            next.push(j);
          }
        }
      }
    }
    if (next.length === 0) return;
    for (const j of next) mask[j] = 255;
  }
}

// How much of the marker's tint a pixel must carry to be its blended edge.
const FRINGE_SHARE = 0.1;
// A pinkish gap in the mask this narrow is a speck of the marker its colour
// test missed, not something in front of it.
const SPECK_PX = 3;
// Magenta is green missing: 0 for a grey, 0.5 for the pure marker, whatever
// the light. A shadow, which only darkens its surface, leaves it unchanged.
export const pinkness = (r: number, g: number, b: number): number =>
  ((r + b) / 2 - g) / Math.max(1, r + g + b);

// The marker's blended edge taken into its mask, in place. An image model
// fades the marker into the surface over a few pixels, too mixed for
// isMarkerPixel. From each edge of the mask, up to `reach` px outward are
// taken as far as the last one pinker than the clean surface past that reach
// (a white glint on the marker's rim can lie between), and one more, which
// the resample always blends.
export function growFringe(
  canvas: RgbImage,
  mask: Uint8Array,
  reach: number,
): void {
  const { width, height, rgb } = canvas;
  const extent = maskExtent(mask, width, height);
  if (!extent) return;
  const { x0, y0, x1, y1 } = extent;
  const pinkAt = (i: number) =>
    pinkness(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]);
  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    for (let i = y * width + x0; i <= y * width + x1; i++) {
      if (mask[i] === 0) continue;
      sum += pinkAt(i);
      count++;
    }
  }
  const marker = sum / count;
  const fringe: number[] = [];
  const walk = (i: number, x: number, y: number, dx: number, dy: number) => {
    // By the canvas's edge the surface is read from what there is.
    const room = Math.min(
      reach + 3,
      dx === 0 ? reach + 3 : dx > 0 ? width - 1 - x : x,
      dy === 0 ? reach + 3 : dy > 0 ? height - 1 - y : y,
    );
    const step = dy * width + dx;
    if (room < 1 || mask[i + step] !== 0) return;
    // Past a speck, or a thin thing in front, lies the marker again.
    for (let d = 2; d <= room; d++) {
      if (mask[i + d * step] === 0) continue;
      for (let s = 1; s < d && d <= SPECK_PX + 1; s++) {
        const j = i + s * step;
        // Brown and copper lean pink too, but with less blue than green.
        if (
          pinkAt(j) >= FRINGE_SHARE * marker &&
          rgb[3 * j + 2] > rgb[3 * j + 1]
        ) {
          fringe.push(j);
        }
      }
      return;
    }
    let clean = 0;
    for (const past of [1, 2, 3]) {
      clean += pinkAt(i + Math.min(room, reach + past) * step) / 3;
    }
    const least = clean + FRINGE_SHARE * (marker - clean);
    let last = 0;
    for (let d = 1; d <= Math.min(reach, room); d++) {
      if (pinkAt(i + d * step) >= least) last = d;
    }
    for (let d = 1; d <= Math.min(reach, room, last + 1); d++) {
      fringe.push(i + d * step);
    }
  };
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * width + x;
      if (mask[i] === 0) continue;
      // Slantwise too: along a rounded corner the straight ways stay in the
      // blended edge.
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx !== 0 || dy !== 0) walk(i, x, y, dx, dy);
        }
      }
    }
  }
  for (const j of fringe) mask[j] = 255;
}

export interface Corners {
  tl: Point;
  tr: Point;
  br: Point;
  bl: Point;
}

// How wide a cut-out's soft edge is on the canvas, at most.
const SOFT_EDGE_PX = 4;

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));

// One gain per channel, read from the brightest pixels of the whole setting
// (they show the light, not the surface the product stands on), the marker
// and anything marker-coloured left out.
export function lightGain(
  canvas: RgbImage,
  markerMask: Uint8Array,
): [number, number, number] {
  const { width, height, rgb } = canvas;
  const bins = 766;
  const count = new Float64Array(bins);
  const sums = [
    new Float64Array(bins),
    new Float64Array(bins),
    new Float64Array(bins),
  ];
  let total = 0;
  for (let i = 0; i < width * height; i++) {
    if (markerMask[i] !== 0) continue;
    const r = rgb[3 * i];
    const g = rgb[3 * i + 1];
    const b = rgb[3 * i + 2];
    if (isMarkerPixel(r, g, b)) continue;
    const bin = r + g + b;
    count[bin]++;
    sums[0][bin] += r;
    sums[1][bin] += g;
    sums[2][bin] += b;
    total++;
  }
  const want = Math.max(1, Math.round(total * LIGHT_BRIGHTEST_SHARE));
  const mean = [0, 0, 0];
  let taken = 0;
  for (let bin = bins - 1; bin >= 0 && taken < want; bin--) {
    if (count[bin] === 0) continue;
    const share = Math.min(1, (want - taken) / count[bin]);
    for (const k of [0, 1, 2]) mean[k] += sums[k][bin] * share;
    taken += count[bin] * share;
  }
  const grey = (mean[0] + mean[1] + mean[2]) / 3;
  if (taken === 0 || grey === 0) return [1, 1, 1];
  return mean.map((m) => clamp(m / grey, GAIN_RANGE.min, GAIN_RANGE.max)) as [
    number,
    number,
    number,
  ];
}

export interface ComposeInput {
  // The setting at the canvas size, written in place.
  canvas: RgbImage;
  // Canvas size, 255 = visible marker.
  markerMask: Uint8Array;
  // Canvas px.
  quad: Corners;
  product: {
    rgb: Uint8Array;
    alpha: Uint8Array;
    width: number;
    height: number;
  };
  // The product's top left on the canvas.
  at: { x: number; y: number };
  gain: [number, number, number];
  front: MountFront;
  shadow: { radiusPx: number; opacity: number };
  deadline?: number;
  now?: () => number;
}

// A point inside the convex quad, its edges included.
function insideQuad(q: Corners, x: number, y: number): boolean {
  const p = [q.tl, q.tr, q.br, q.bl];
  let side = 0;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = p[i];
    const [x1, y1] = p[(i + 1) % 4];
    const cross = (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
    if (cross === 0) continue;
    const s = cross > 0 ? 1 : -1;
    if (side === 0) side = s;
    else if (s !== side) return false;
  }
  return true;
}

// Three box blurs of `src` (w x h), each `r` px each side: close to a
// Gaussian, and nothing reaches past 3r.
function boxBlur3(
  src: Float32Array,
  w: number,
  h: number,
  r: number,
  check?: () => void,
): Float32Array {
  let a: Float32Array = src;
  let b: Float32Array = new Float32Array(w * h);
  const span = 2 * r + 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      check?.();
      const row = y * w;
      let acc = 0;
      for (let x = -r; x <= r; x++) if (x >= 0 && x < w) acc += a[row + x];
      for (let x = 0; x < w; x++) {
        b[row + x] = acc / span;
        const out = x - r;
        const inn = x + r + 1;
        if (out >= 0) acc -= a[row + out];
        if (inn < w) acc += a[row + inn];
      }
    }
    [a, b] = [b, a];
    for (let x = 0; x < w; x++) {
      if (x % 64 === 0) check?.();
      let acc = 0;
      for (let y = -r; y <= r; y++) if (y >= 0 && y < h) acc += a[y * w + x];
      for (let y = 0; y < h; y++) {
        b[y * w + x] = acc / span;
        const out = y - r;
        const inn = y + r + 1;
        if (out >= 0) acc -= a[out * w + x];
        if (inn < h) acc += a[inn * w + x];
      }
    }
    [a, b] = [b, a];
  }
  return a;
}

export function composeMount(input: ComposeInput): {
  filledPx: number;
  magentaPx: number;
} {
  const { canvas, markerMask: mask, quad, product, at, gain, front } = input;
  const { width: W, height: H, rgb: px } = canvas;
  const now = input.now ?? Date.now;
  const deadline = input.deadline;
  const check =
    deadline === undefined
      ? undefined
      : () => {
          if (now() > deadline) throw new MountTimeout();
        };

  // The product's alpha on the canvas.
  const px0 = Math.max(0, Math.floor(at.x));
  const py0 = Math.max(0, Math.floor(at.y));
  const px1 = Math.min(W, Math.floor(at.x) + product.width);
  const py1 = Math.min(H, Math.floor(at.y) + product.height);
  const ox = Math.floor(at.x);
  const oy = Math.floor(at.y);
  const alphaAt = (x: number, y: number): number =>
    x < px0 || x >= px1 || y < py0 || y >= py1
      ? 0
      : product.alpha[(y - oy) * product.width + (x - ox)];
  const productColour = (x: number, y: number, k: number): number =>
    clamp(
      Math.round(
        product.rgb[((y - oy) * product.width + (x - ox)) * 3 + k] * gain[k],
      ),
      0,
      255,
    );

  // The marker's extent and its size each way.
  const extent = maskExtent(mask, W, H, check);
  const hasMarker = extent !== null;
  const {
    x0: mx0,
    y0: my0,
    x1: mx1,
    y1: my1,
  } = extent ?? {
    x0: W,
    y0: H,
    x1: -1,
    y1: -1,
  };
  const edge = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const markerW = (edge(quad.tl, quad.tr) + edge(quad.bl, quad.br)) / 2 + 1;
  const markerH = (edge(quad.tl, quad.bl) + edge(quad.tr, quad.br)) / 2 + 1;
  const bandV = BAND_FILL_MAX * markerH;
  const bandH = BAND_FILL_MAX * markerW;
  const sliver = Math.max(SLIVER.px, SLIVER.productShare * product.width);

  // The setting's own pixels in the quad, for what covers the marker.
  let kept: Uint8Array | null = null;
  let kx0 = 0;
  let ky0 = 0;
  let kw = 0;
  let kh = 0;
  if (front === "covering") {
    const xs = [quad.tl[0], quad.tr[0], quad.br[0], quad.bl[0]];
    const ys = [quad.tl[1], quad.tr[1], quad.br[1], quad.bl[1]];
    kx0 = clamp(Math.floor(Math.min(...xs)), 0, W);
    ky0 = clamp(Math.floor(Math.min(...ys)), 0, H);
    kw = clamp(Math.ceil(Math.max(...xs)) + 1, 0, W) - kx0;
    kh = clamp(Math.ceil(Math.max(...ys)) + 1, 0, H) - ky0;
    kept = new Uint8Array(Math.max(0, kw * kh * 3));
    for (let y = 0; y < kh; y++) {
      const from = ((ky0 + y) * W + kx0) * 3;
      kept.set(px.subarray(from, from + kw * 3), y * kw * 3);
    }
  }

  // Marker pixels the product leaves uncovered.
  const uncovered = (x: number, y: number) =>
    x >= 0 &&
    y >= 0 &&
    x < W &&
    y < H &&
    mask[y * W + x] !== 0 &&
    alphaAt(x, y) < 128;
  const filled = new Uint8Array(hasMarker ? W * H : 0);
  let filledPx = 0;
  const bare = (x: number, y: number) => uncovered(x, y) && !filled[y * W + x];

  if (hasMarker) {
    // Bands along the marker's edges: a run of uncovered marker pixels that
    // starts at the marker's edge and is no deeper than the band, filled by
    // reflecting the setting just outside that edge; a pixel two edges reach
    // is filled from the nearer. A corner is deep both ways until the bands
    // beside it are filled, so the edges are walked again while they fill.
    const bw = mx1 - mx0 + 1;
    const depth = new Uint16Array(bw * (my1 - my0 + 1));
    const source = new Int32Array(depth.length);
    const band = (
      x0: number,
      y0: number,
      dx: number,
      dy: number,
      limit: number,
    ) => {
      if (!bare(x0, y0)) return;
      const ox0 = x0 - dx;
      const oy0 = y0 - dy;
      if (
        ox0 >= 0 &&
        oy0 >= 0 &&
        ox0 < W &&
        oy0 < H &&
        mask[oy0 * W + ox0] !== 0
      ) {
        return;
      }
      let n = 0;
      while (n <= limit && bare(x0 + n * dx, y0 + n * dy)) n++;
      if (n > limit) return;
      for (let k = 0; k < n; k++) {
        let sx = ox0 - k * dx;
        let sy = oy0 - k * dy;
        const sxc = clamp(sx, 0, W - 1);
        const syc = clamp(sy, 0, H - 1);
        if (mask[syc * W + sxc] !== 0) {
          sx = ox0;
          sy = oy0;
        }
        const b = (y0 + k * dy - my0) * bw + (x0 + k * dx - mx0);
        if (depth[b] !== 0 && depth[b] <= k + 1) continue;
        depth[b] = k + 1;
        source[b] = clamp(sy, 0, H - 1) * W + clamp(sx, 0, W - 1);
      }
    };
    for (let round = 0, before = -1; round < 4 && filledPx > before; round++) {
      before = filledPx;
      for (let y = my0; y <= my1; y++) {
        check?.();
        for (let x = mx0; x <= mx1; x++) {
          if (!bare(x, y)) continue;
          band(x, y, 0, 1, bandV);
          band(x, y, 0, -1, bandV);
          band(x, y, 1, 0, bandH);
          band(x, y, -1, 0, bandH);
        }
      }
      for (let b = 0; b < depth.length; b++) {
        if (depth[b] === 0) continue;
        depth[b] = 0;
        const i = (my0 + Math.floor(b / bw)) * W + mx0 + (b % bw);
        const j = source[b];
        px.copyWithin(i * 3, j * 3, j * 3 + 3);
        filled[i] = 1;
        filledPx++;
      }
    }

    // Slivers: a thin run of uncovered marker pixels between pixels that
    // show something else, filled from those pixels as they will be seen.
    const seen = (x: number, y: number, k: number): number => {
      const a = alphaAt(x, y);
      const under = px[(y * W + x) * 3 + k];
      if (a === 0) return under;
      // A soft edge over the marker is laid on the setting further down.
      if (a >= 128 && mask[y * W + x] !== 0 && !filled[y * W + x]) {
        return productColour(x, y, k);
      }
      return Math.round((productColour(x, y, k) * a + under * (255 - a)) / 255);
    };
    const runOf = (x: number, y: number, dx: number, dy: number) => {
      let a = 0;
      while (uncovered(x - (a + 1) * dx, y - (a + 1) * dy)) a++;
      let b = 0;
      while (uncovered(x + (b + 1) * dx, y + (b + 1) * dy)) b++;
      return { a, b, n: a + b + 1 };
    };
    const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
    for (let y = my0; y <= my1; y++) {
      check?.();
      for (let x = mx0; x <= mx1; x++) {
        if (filled[y * W + x] || !uncovered(x, y)) continue;
        const across = runOf(x, y, 1, 0);
        const down = runOf(x, y, 0, 1);
        const pick =
          across.n <= down.n
            ? { ...across, dx: 1, dy: 0 }
            : {
                ...down,
                dx: 0,
                dy: 1,
              };
        if (pick.n > sliver) continue;
        const sx0 = x - (pick.a + 1) * pick.dx;
        const sy0 = y - (pick.a + 1) * pick.dy;
        const sx1 = x + (pick.b + 1) * pick.dx;
        const sy1 = y + (pick.b + 1) * pick.dy;
        if (!inside(sx0, sy0) || !inside(sx1, sy1)) continue;
        const t = (pick.a + 1) / (pick.n + 1);
        const i = y * W + x;
        for (const k of [0, 1, 2]) {
          px[i * 3 + k] = Math.round(
            seen(sx0, sy0, k) * (1 - t) + seen(sx1, sy1, k) * t,
          );
        }
        filled[i] = 1;
        filledPx++;
      }
    }
  }

  // The product's soft edge is laid half over what is under it: where that is
  // the marker, it takes the colour of the setting beside it first.
  if (hasMarker) {
    const y0 = Math.max(my0, py0);
    const y1 = Math.min(my1, py1 - 1);
    const x0 = Math.max(mx0, px0);
    const x1 = Math.min(mx1, px1 - 1);
    for (let pass = 0; pass < SOFT_EDGE_PX; pass++) {
      const found: [number, number][] = [];
      for (let y = y0; y <= y1; y++) {
        check?.();
        for (let x = x0; x <= x1; x++) {
          const i = y * W + x;
          if (mask[i] === 0 || filled[i]) continue;
          const a = alphaAt(x, y);
          if (a < 128 || a === 255) continue;
          for (const [nx, ny] of [
            [x, y - 1],
            [x, y + 1],
            [x - 1, y],
            [x + 1, y],
          ]) {
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const j = ny * W + nx;
            if (mask[j] !== 0 && !filled[j]) continue;
            found.push([i, j]);
            break;
          }
        }
      }
      if (found.length === 0) break;
      for (const [i, j] of found) {
        px.copyWithin(i * 3, j * 3, j * 3 + 3);
        filled[i] = 1;
      }
    }
  }

  // The contact shadow: the product's alpha blurred, multiplied in where the
  // product does not cover the setting whole.
  const { radiusPx, opacity } = input.shadow;
  const r = Math.max(1, Math.ceil(radiusPx / 2));
  const pad = 3 * r;
  const sx0 = Math.max(0, px0 - pad);
  const sy0 = Math.max(0, py0 - pad);
  const sx1 = Math.min(W, px1 + pad);
  const sy1 = Math.min(H, py1 + pad);
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;
  if (sw > 0 && sh > 0 && opacity > 0) {
    const a = new Float32Array(sw * sh);
    for (let y = py0; y < py1; y++) {
      for (let x = px0; x < px1; x++) {
        a[(y - sy0) * sw + (x - sx0)] = alphaAt(x, y) / 255;
      }
    }
    const blurred = boxBlur3(a, sw, sh, r, check);
    for (let y = sy0; y < sy1; y++) {
      check?.();
      for (let x = sx0; x < sx1; x++) {
        if (alphaAt(x, y) === 255) continue;
        const v = blurred[(y - sy0) * sw + (x - sx0)];
        if (v <= 0) continue;
        const f = 1 - opacity * Math.min(1, v);
        const i = (y * W + x) * 3;
        px[i] = Math.round(px[i] * f);
        px[i + 1] = Math.round(px[i + 1] * f);
        px[i + 2] = Math.round(px[i + 2] * f);
      }
    }
  }

  // The product laid over, its light matched.
  for (let y = py0; y < py1; y++) {
    check?.();
    for (let x = px0; x < px1; x++) {
      const a = alphaAt(x, y);
      if (a === 0) continue;
      const i = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) {
        const c = productColour(x, y, k);
        px[i + k] =
          a === 255 ? c : Math.round((c * a + px[i + k] * (255 - a)) / 255);
      }
    }
  }

  // What stood in front of the marker stays in front of the product.
  if (kept) {
    for (let y = 0; y < kh; y++) {
      check?.();
      for (let x = 0; x < kw; x++) {
        const cx = kx0 + x;
        const cy = ky0 + y;
        if (mask[cy * W + cx] !== 0 || !insideQuad(quad, cx, cy)) continue;
        const i = (cy * W + cx) * 3;
        const j = (y * kw + x) * 3;
        px[i] = kept[j];
        px[i + 1] = kept[j + 1];
        px[i + 2] = kept[j + 2];
      }
    }
  }

  // Marker pixels the product does not cover that nothing filled, or that were
  // filled with the marker's colour; the product's own are never counted.
  let magentaPx = 0;
  if (hasMarker) {
    for (let y = my0; y <= my1; y++) {
      check?.();
      for (let x = mx0; x <= mx1; x++) {
        const i = y * W + x;
        if (mask[i] === 0 || alphaAt(x, y) >= 128) continue;
        if (
          !filled[i] ||
          isMarkerPixel(px[3 * i], px[3 * i + 1], px[3 * i + 2])
        ) {
          magentaPx++;
        }
      }
    }
  }
  return { filledPx, magentaPx };
}
