// The marker's colour taken back out of what reflects it. A pale, glossy
// surface (marble, a glazed tile) returns a faint pink of the magenta marker,
// and it stays when the product covers the marker. Pure: the setting at the
// canvas size and the marker's mask in; the canvas is written in place.
//
// What tells a reflection from a thing that is pink itself is how it lies:
// it starts at the marker and only fades outward. A pink cloth keeps its pink
// to its hem, and a flower past clean surface is not reached.

import { pinkness, type RgbImage } from "@/domain/mount-pixels";

// The picture is read in cells this share of its shorter side, so a vein, a
// grout line or the grain does not count as a change of tint.
const CELL_SHARE = 0.004;
const MIN_CELL_PX = 2;
// Of the marker's own tint. On generated settings a cell held at most 0.16;
// past this it is a pink thing (a petal is over 0.2), or a mirror.
const REFLECTION_MAX = 0.18;
// A pixel past the first is let go of little by little, to none at the
// second: what is narrower than a cell, a ribbon, is told by its pixels.
const PIXEL_MAX = { from: 0.18, to: 0.24 } as const;
// Green over blue, of the brightness. Wood and copper lean pink as well, but
// yellow more: cream stays under this, oak is near 0.1.
const YELLOW_MAX = 0.05;
// Of the brightness beside it: darker, a colour says nothing.
const DARK_MAX = 0.15;
// A tint that falls by this much from one cell to the next, and to less than
// this share of what it was, is the edge of a thing: the steepest reflection
// measured faded by a fifth a cell.
const EDGE_DROP = 0.02;
const EDGE_KEEPS = 0.75;

export function clearReflection(
  canvas: RgbImage,
  mask: Uint8Array,
  check?: () => void,
): void {
  const { width, height, rgb } = canvas;
  const cell = Math.max(
    MIN_CELL_PX,
    Math.round(CELL_SHARE * Math.min(width, height)),
  );
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const cells = cols * rows;

  const sums = new Float64Array(cells * 3);
  const counts = new Uint32Array(cells);
  const marked = new Uint8Array(cells);
  const marker = [0, 0, 0];
  let [x0, y0, x1, y1] = [cols, rows, -1, -1];
  for (let y = 0; y < height; y++) {
    if (y % 64 === 0) check?.();
    const cy = Math.floor(y / cell);
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const cx = Math.floor(x / cell);
      const c = cy * cols + cx;
      if (mask[i] !== 0) {
        marked[c] = 1;
        for (let k = 0; k < 3; k++) marker[k] += rgb[3 * i + k];
        x0 = Math.min(x0, cx);
        x1 = Math.max(x1, cx);
        y0 = Math.min(y0, cy);
        y1 = Math.max(y1, cy);
      } else {
        counts[c]++;
        for (let k = 0; k < 3; k++) sums[3 * c + k] += rgb[3 * i + k];
      }
    }
  }
  const total = marker[0] + marker[1] + marker[2];
  if (total === 0) return;
  const markerTint = pinkness(marker[0], marker[1], marker[2]);
  if (markerTint <= 0) return;
  // What one whole share of the marker's tint adds to each channel, of the
  // brightness; the three cancel out, so taking it away keeps the brightness.
  const cast = marker.map((m) => m / total - 1 / 3);

  // Rings of cells outward from the marker, as far as its shorter side.
  const rings: number[][] = [[]];
  const ring = new Int16Array(cells).fill(-1);
  for (let c = 0; c < cells; c++) {
    if (marked[c] === 0) continue;
    ring[c] = 0;
    rings[0].push(c);
  }
  const reach = Math.min(x1 - x0, y1 - y0) + 1;
  const around = (c: number, visit: (n: number) => void) => {
    const cx = c % cols;
    const cy = (c - cx) / cols;
    for (let ny = Math.max(0, cy - 1); ny <= Math.min(rows - 1, cy + 1); ny++) {
      for (
        let nx = Math.max(0, cx - 1);
        nx <= Math.min(cols - 1, cx + 1);
        nx++
      ) {
        if (nx !== cx || ny !== cy) visit(ny * cols + nx);
      }
    }
  };
  for (let d = 1; d <= reach; d++) {
    const next: number[] = [];
    for (const c of rings[d - 1]) {
      around(c, (n) => {
        if (ring[n] !== -1) return;
        ring[n] = d;
        next.push(n);
      });
    }
    if (next.length === 0) break;
    rings.push(next);
  }

  // The light a reflection adds does not depend on what it falls on: a dark
  // vein takes as much of it as the pale stone around it. So a cell's tint is
  // told against the brightest cell beside it, not its own darkness.
  const lit = new Float32Array(cells);
  for (const cellsOf of rings) {
    for (const c of cellsOf) {
      const look = (n: number) => {
        if (counts[n] === 0) return;
        const sum = sums[3 * n] + sums[3 * n + 1] + sums[3 * n + 2];
        lit[c] = Math.max(lit[c], sum / counts[n]);
      };
      look(c);
      around(c, look);
    }
  }

  // Cells whose tint can be read: not black, nor wood, nor a pink thing.
  const legible = new Uint8Array(cells);
  // A ring's cells that lie past or before an illegible thing (a dark bowl,
  // a wooden spoon) are settled from the cells to their sides, one at a time.
  const known = new Uint8Array(cells);
  const fromSides = (
    hidden: number[],
    settle: (c: number, sides: number[]) => boolean,
  ) => {
    for (let left = hidden; left.length > 0; ) {
      const settled: number[] = [];
      const still: number[] = [];
      for (const c of left) {
        const sides: number[] = [];
        around(c, (n) => {
          if (ring[n] === ring[c] && known[n] && legible[n]) sides.push(n);
        });
        if (sides.length > 0 && settle(c, sides)) settled.push(c);
        else still.push(c);
      }
      if (settled.length === 0) return;
      for (const c of settled) known[c] = 1;
      left = still;
    }
  };

  // Outward: a cell holds no more of the marker's tint than the cells between
  // it and the marker. The cells touching the marker are mostly the contact's
  // dark line, so they are read from the ones past them.
  const reflected = new Float32Array(cells);
  const level = new Float32Array(cells);
  const most = (from: number[]) =>
    from.reduce((m, n) => Math.max(m, reflected[n]), 0);
  for (let d = 2; d < rings.length; d++) {
    const hidden: number[] = [];
    for (const c of rings[d]) {
      const [r, g, b] = [sums[3 * c], sums[3 * c + 1], sums[3 * c + 2]];
      const sum = r + g + b;
      const seen = pinkness(r, g, b) / markerTint;
      if (
        sum <= DARK_MAX * counts[c] * lit[c] ||
        seen > REFLECTION_MAX ||
        g - b > YELLOW_MAX * sum
      ) {
        continue;
      }
      legible[c] = 1;
      level[c] = Math.max(0, (seen * sum) / (counts[c] * lit[c]));
      const before: number[] = [];
      around(c, (n) => {
        if (ring[n] === d - 1 && (legible[n] || d === 2)) before.push(n);
      });
      if (before.length === 0) {
        hidden.push(c);
        continue;
      }
      known[c] = 1;
      reflected[c] = d === 2 ? level[c] : Math.min(level[c], most(before));
    }
    fromSides(hidden, (c, sides) => {
      reflected[c] = Math.min(level[c], most(sides));
      return true;
    });
  }
  for (const d of [1, 0]) {
    for (const c of rings[d] ?? []) {
      const past: number[] = [];
      around(c, (n) => {
        if (ring[n] === d + 1) past.push(n);
      });
      reflected[c] = most(past);
      legible[c] = 1;
    }
  }

  // Inward: what is left of it where it has faded is the surface's own tint.
  const own = new Float32Array(cells);
  known.fill(0);
  const goesOn = (c: number, n: number) =>
    reflected[n] >= reflected[c] * EDGE_KEEPS ||
    reflected[c] - reflected[n] <= EDGE_DROP;
  const least = (c: number, from: number[]) =>
    from.reduce((m, n) => Math.min(m, own[n]), reflected[c]);
  for (let d = rings.length - 1; d >= 0; d--) {
    const hidden: number[] = [];
    for (const c of rings[d]) {
      const past: number[] = [];
      let further = 0;
      around(c, (n) => {
        if (ring[n] !== d + 1) return;
        further++;
        if (legible[n]) past.push(n);
      });
      own[c] = least(
        c,
        past.filter((n) => goesOn(c, n)),
      );
      if (further > 0 && past.length === 0) hidden.push(c);
      else known[c] = 1;
    }
    fromSides(hidden, (c, sides) => {
      const on = sides.filter((n) => goesOn(c, n));
      own[c] = least(c, on);
      return on.length > 0;
    });
  }

  // Where a vein crosses, a cell or two can still pass for a thing of their
  // own; a thing worth keeping fills a third of the cells around it, at its
  // corner too.
  const surface = new Float32Array(cells);
  const near: number[] = [];
  for (const cellsOf of rings) {
    for (const c of cellsOf) {
      near.length = 0;
      const cx = c % cols;
      const cy = (c - cx) / cols;
      for (let y = Math.max(0, cy - 2); y <= Math.min(rows - 1, cy + 2); y++) {
        for (
          let x = Math.max(0, cx - 2);
          x <= Math.min(cols - 1, cx + 2);
          x++
        ) {
          if (ring[y * cols + x] >= 0) near.push(own[y * cols + x]);
        }
      }
      near.sort((a, b) => a - b);
      surface[c] = Math.min(own[c], near[Math.floor(near.length * 0.7)]);
    }
  }
  const added = new Float32Array(cells);
  for (const cellsOf of rings) {
    for (const c of cellsOf) added[c] = (reflected[c] - surface[c]) * lit[c];
  }

  // Between the cells' centres both are read in a straight line.
  const read = (grid: Float32Array, x: number, y: number): number => {
    const gx = Math.min(cols - 1, Math.max(0, (x + 0.5) / cell - 0.5));
    const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const ax = Math.floor(gx);
    const ay = Math.floor(gy);
    const bx = Math.min(cols - 1, ax + 1);
    const by = Math.min(rows - 1, ay + 1);
    const tx = gx - ax;
    const ty = gy - ay;
    return (
      (grid[ay * cols + ax] * (1 - tx) + grid[ay * cols + bx] * tx) * (1 - ty) +
      (grid[by * cols + ax] * (1 - tx) + grid[by * cols + bx] * tx) * ty
    );
  };
  for (let y = 0; y < height; y++) {
    if (y % 64 === 0) check?.();
    const cy = Math.floor(y / cell);
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (ring[cy * cols + Math.floor(x / cell)] < 0 || mask[i] !== 0) continue;
      const [r, g, b] = [rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]];
      const tint = (pinkness(r, g, b) / markerTint) * (r + g + b);
      const past = tint - read(surface, x, y) * (r + g + b);
      const kept =
        (PIXEL_MAX.to - tint / Math.max(1, read(lit, x, y))) /
        (PIXEL_MAX.to - PIXEL_MAX.from);
      const light = Math.min(read(added, x, y), past) * Math.min(1, kept);
      if (light <= 0) continue;
      rgb[3 * i] = Math.max(0, Math.round(r - light * cast[0]));
      rgb[3 * i + 1] = Math.min(255, Math.round(g - light * cast[1]));
      rgb[3 * i + 2] = Math.min(
        255,
        Math.max(0, Math.round(b - light * cast[2])),
      );
    }
  }
}
