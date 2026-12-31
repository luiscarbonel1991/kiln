import { beforeEach, describe, expect, it } from "vitest";
import { isMarkerPixel, NOISE_FLOOR } from "@/domain/marker-pixels";
import {
  composeMount,
  growFringe,
  growMask,
  lightGain,
  MountTimeout,
} from "@/domain/mount-pixels";
import type { PixelRect } from "@/domain/qc-pixels";

// Settings and products drawn here as arrays, three bytes a pixel for the
// setting and the product, one for the alpha and the marker's mask (255 =
// visible marker). A pixel is indexed whole: (y * width + x) * 3 + channel.

type Rgb = [number, number, number];
type Point = [number, number];

// The setting at the canvas size: the pass writes into its bytes.
interface Canvas {
  width: number;
  height: number;
  rgb: Uint8Array;
}

function canvasOf(width: number, height: number, fill: Rgb): Canvas {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) rgb.set(fill, i * 3);
  return { width, height, rgb };
}

const copyOf = (c: Canvas): Canvas => ({
  width: c.width,
  height: c.height,
  rgb: c.rgb.slice(),
});

function paint(c: Canvas, box: PixelRect, colour: Rgb) {
  for (let y = box.y; y < box.y + box.h; y++) {
    for (let x = box.x; x < box.x + box.w; x++) {
      if (x < 0 || y < 0 || x >= c.width || y >= c.height) continue;
      c.rgb.set(colour, (y * c.width + x) * 3);
    }
  }
}

const at = (c: Canvas, x: number, y: number): Rgb => {
  const i = (Math.floor(y) * c.width + Math.floor(x)) * 3;
  return [c.rgb[i], c.rgb[i + 1], c.rgb[i + 2]];
};

function maskOf(width: number, height: number, boxes: PixelRect[]) {
  const mask = new Uint8Array(width * height);
  for (const b of boxes) {
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) mask[y * width + x] = 255;
    }
  }
  return mask;
}

const cornersOf = (b: PixelRect) => ({
  tl: [b.x, b.y] as Point,
  tr: [b.x + b.w - 1, b.y] as Point,
  br: [b.x + b.w - 1, b.y + b.h - 1] as Point,
  bl: [b.x, b.y + b.h - 1] as Point,
});

interface Product {
  rgb: Uint8Array;
  alpha: Uint8Array;
  width: number;
  height: number;
}

// A plate whose colour moves with x and y (so its own pixels can be told
// apart), opaque except where `clear` says.
function plate(
  width: number,
  height: number,
  options: {
    colour?: (x: number, y: number) => Rgb;
    clear?: (x: number, y: number) => boolean;
  } = {},
): Product {
  const colour =
    options.colour ??
    ((x: number, y: number): Rgb => [120 + (x % 40), 96 + (y % 30), 60]);
  const rgb = new Uint8Array(width * height * 3);
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      rgb.set(colour(x, y), i * 3);
      alpha[i] = options.clear?.(x, y) ? 0 : 255;
    }
  }
  return { rgb, alpha, width, height };
}

const W = 400;
const H = 360;
const WALL: Rgb = [200, 196, 190];
const MAGENTA: Rgb = [230, 20, 220];
const MARKER = { x: 120, y: 130, w: 160, h: 96 };
const SHADOW = { radiusPx: 6, opacity: 0.3 };
const FLOOR = Math.max(64, NOISE_FLOOR * W * H);

// The setting: a plain wall with a magenta marker.
function setting(extra?: (c: Canvas) => void): Canvas {
  const c = canvasOf(W, H, WALL);
  extra?.(c);
  paint(c, MARKER, MAGENTA);
  return c;
}

function compose(input: {
  canvas: Canvas;
  product: Product;
  place: { x: number; y: number };
  mask?: Uint8Array;
  gain?: [number, number, number];
  front?: "nothing" | "covering";
}) {
  return composeMount({
    canvas: input.canvas,
    markerMask: input.mask ?? maskOf(W, H, [MARKER]),
    quad: cornersOf(MARKER),
    product: input.product,
    at: input.place,
    gain: input.gain ?? [1, 1, 1],
    front: input.front ?? "nothing",
    shadow: SHADOW,
  });
}

// Distance from a pixel's centre to a box, 0 inside.
function distance(x: number, y: number, b: PixelRect): number {
  const dx = Math.max(b.x - (x + 0.5), 0, x + 0.5 - (b.x + b.w));
  const dy = Math.max(b.y - (y + 0.5), 0, y + 0.5 - (b.y + b.h));
  return Math.hypot(dx, dy);
}

const mean = (c: Rgb) => (c[0] + c[1] + c[2]) / 3;

// Marker-coloured pixels left anywhere in the canvas outside a box.
function magentaOutside(c: Canvas, box: PixelRect | null): number {
  let n = 0;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (box && distance(x, y, box) === 0) continue;
      const [r, g, b] = at(c, x, y);
      if (isMarkerPixel(r, g, b)) n++;
    }
  }
  return n;
}

// The plate overhanging the marker by about 3 % on each axis.
const PLATE = { x: 118, y: 129, w: 165, h: 99 };

describe("lightGain", () => {
  const S = 200;
  const marker = { x: 70, y: 80, w: 40, h: 30 };
  const highlights = { x: 140, y: 10, w: 50, h: 50 };

  it("a setting whose brightest 5 % is neutral grey gives a gain of 1 +/- 0.02 per channel", () => {
    const c = canvasOf(S, S, [130, 120, 110]);
    paint(c, highlights, [235, 235, 235]);
    paint(c, marker, MAGENTA);
    const gain = lightGain(c, maskOf(S, S, [marker]));
    expect(gain).toHaveLength(3);
    for (const g of gain) expect(Math.abs(g - 1)).toBeLessThanOrEqual(0.02);
  });

  it("a strongly coloured surface (red over blue 2) around the marker under neutral highlights elsewhere still gives 1 +/- 0.02 per channel", () => {
    const c = canvasOf(S, S, [150, 150, 150]);
    // A warm surface around the marker, the product's place.
    paint(c, { x: 30, y: 50, w: 120, h: 90 }, [200, 140, 100]);
    paint(c, highlights, [240, 240, 240]);
    paint(c, marker, MAGENTA);
    const gain = lightGain(c, maskOf(S, S, [marker]));
    for (const g of gain) expect(Math.abs(g - 1)).toBeLessThanOrEqual(0.02);
  });

  it("a setting under warm light over the whole of it (its brightest 5 % red over blue 1.2) gives red a higher gain than blue, each within 0.85..1.15", () => {
    const c = canvasOf(S, S, [150, 130, 115]);
    paint(c, highlights, [250, 225, 208]);
    paint(c, marker, MAGENTA);
    const [r, g, b] = lightGain(c, maskOf(S, S, [marker]));
    expect(r).toBeGreaterThan(b);
    expect(r).toBeGreaterThan(1.02);
    expect(b).toBeLessThan(0.98);
    for (const v of [r, g, b]) {
      expect(v).toBeGreaterThanOrEqual(0.85);
      expect(v).toBeLessThanOrEqual(1.15);
    }
  });

  it("marker-coloured pixels are left out of the brightest 5 %: a bright magenta marker does not move the gain", () => {
    const c = canvasOf(S, S, [90, 90, 90]);
    paint(c, highlights, [120, 120, 120]);
    // The marker, 9 % of the setting, in its mask; a magenta reflection
    // beside it the mask leaves out.
    const big = { x: 10, y: 120, w: 60, h: 60 };
    paint(c, big, [255, 40, 255]);
    paint(c, { x: 90, y: 150, w: 30, h: 30 }, [250, 60, 240]);
    const gain = lightGain(c, maskOf(S, S, [big]));
    for (const g of gain) expect(Math.abs(g - 1)).toBeLessThanOrEqual(0.02);
  });

  it("a gain past its range is held at 0.85..1.15", () => {
    const c = canvasOf(S, S, [100, 80, 70]);
    paint(c, highlights, [255, 150, 100]);
    const [r, g, b] = lightGain(c, maskOf(S, S, []));
    expect(r).toBeCloseTo(1.15, 3);
    expect(b).toBeCloseTo(0.85, 3);
    expect(g).toBeGreaterThanOrEqual(0.85);
    expect(g).toBeLessThanOrEqual(1.15);
  });
});

describe("composeMount", () => {
  let base: Canvas;
  beforeEach(() => {
    base = setting();
  });

  it("with the photo's light the gain is exactly 1 and the product's pixels are laid as they are; another gain multiplies them", () => {
    const product = plate(PLATE.w, PLATE.h);
    const c = copyOf(base);
    compose({ canvas: c, product, place: PLATE });
    let checked = 0;
    for (let y = 0; y < PLATE.h; y++) {
      for (let x = 0; x < PLATE.w; x++) {
        const want = [
          ...product.rgb.slice(
            (y * PLATE.w + x) * 3,
            (y * PLATE.w + x) * 3 + 3,
          ),
        ];
        expect(at(c, PLATE.x + x, PLATE.y + y)).toEqual(want);
        checked++;
      }
    }
    expect(checked).toBe(PLATE.w * PLATE.h);

    const warm = copyOf(base);
    compose({ canvas: warm, product, place: PLATE, gain: [1.1, 1, 0.9] });
    for (const [x, y] of [
      [10, 10],
      [80, 50],
      [160, 90],
    ]) {
      const i = (y * PLATE.w + x) * 3;
      const got = at(warm, PLATE.x + x, PLATE.y + y);
      expect(Math.abs(got[0] - product.rgb[i] * 1.1)).toBeLessThanOrEqual(1);
      expect(Math.abs(got[1] - product.rgb[i + 1])).toBeLessThanOrEqual(1);
      expect(Math.abs(got[2] - product.rgb[i + 2] * 0.9)).toBeLessThanOrEqual(
        1,
      );
    }
  });

  it("within 2 px outside the outline the setting is at least 8 % darker, at most 0.35; past four radii it is untouched within 1/255; nothing inside the product is darkened", () => {
    const product = plate(PLATE.w, PLATE.h);
    const c = copyOf(base);
    compose({ canvas: c, product, place: PLATE });
    // Misses are collected and asserted once: an expect per pixel of a
    // 400 x 360 canvas runs past the time limit on a loaded runner.
    const misses: string[] = [];
    const miss = (x: number, y: number, what: string) => {
      if (misses.length < 20) misses.push(`${x},${y}: ${what}`);
    };
    let near = 0;
    let far = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = distance(x, y, PLATE);
        if (d === 0) {
          const i = ((y - PLATE.y) * PLATE.w + (x - PLATE.x)) * 3;
          const got = at(c, x, y);
          for (const k of [0, 1, 2]) {
            if (got[k] < product.rgb[i + k] - 1) miss(x, y, "product darkened");
          }
          continue;
        }
        const was = at(base, x, y);
        const got = at(c, x, y);
        // Never darker than 0.35 of the setting, never lighter.
        for (const k of [0, 1, 2]) {
          if (got[k] < Math.floor(was[k] * 0.65) - 1) miss(x, y, "past 0.35");
          if (got[k] > was[k] + 1) miss(x, y, "lighter");
        }
        // Along each side, away from the corners.
        const alongSide =
          (x >= PLATE.x + 10 && x < PLATE.x + PLATE.w - 10) ||
          (y >= PLATE.y + 10 && y < PLATE.y + PLATE.h - 10);
        if (d <= 2 && alongSide) {
          if (mean(got) > mean(was) * 0.92) miss(x, y, "under 8 % darker");
          near++;
        }
        if (d > 4 * SHADOW.radiusPx) {
          for (const k of [0, 1, 2]) {
            if (Math.abs(got[k] - was[k]) > 1) miss(x, y, "touched far out");
          }
          far++;
        }
      }
    }
    expect(misses).toEqual([]);
    expect(near).toBeGreaterThan(500);
    expect(far).toBeGreaterThan(50_000);
  });

  it("the marker's own shadow band outside the overhang is kept", () => {
    // The model's own shadow of the marker: a band below and to the right.
    const band: Rgb = [150, 146, 140];
    const shaded = setting((c) => {
      paint(c, { x: 126, y: 136, w: 166, h: 102 }, band);
    });
    const c = copyOf(shaded);
    compose({ canvas: c, product: plate(PLATE.w, PLATE.h), place: PLATE });
    let kept = 0;
    for (let y = 136; y < 238; y++) {
      for (let x = 126; x < 292; x++) {
        if (distance(x, y, PLATE) === 0) continue;
        const was = at(shaded, x, y);
        const got = at(c, x, y);
        // Only the contact shadow may darken it further; nothing fills it.
        for (const k of [0, 1, 2]) {
          expect(got[k]).toBeLessThanOrEqual(was[k] + 1);
          expect(got[k]).toBeGreaterThanOrEqual(Math.floor(was[k] * 0.65) - 1);
        }
        expect(mean(got)).toBeLessThan(mean(WALL) - 30);
        kept++;
      }
    }
    expect(kept).toBeGreaterThan(1000);
  });

  it("uncovered bands along the marker's edges up to 6 % of its size on that side, and slivers up to 3 px or 0.6 % of the product's width, are filled from the setting around them, and no marker-coloured pixel is left there; the product is never scaled up", () => {
    // The product at its real width, 8 px shorter than the marker: 4 px of
    // marker (4.2 % of its height) uncovered above and below.
    const short = { x: 118, y: 134, w: 165, h: 88 };
    const c = copyOf(base);
    const result = compose({
      canvas: c,
      product: plate(short.w, short.h),
      place: short,
    });
    expect(result.magentaPx).toBe(0);
    expect(result.filledPx).toBeGreaterThanOrEqual(2 * 4 * 160 * 0.9);
    expect(magentaOutside(c, null)).toBe(0);
    // The product was laid at its own size: the band rows above and below
    // it are the setting's, not the plate's own blue-less colour.
    for (const y of [130, 131, 132, 133, 222, 223, 224, 225]) {
      for (let x = 130; x < 270; x += 10)
        expect(at(c, x, y)[2]).toBeGreaterThan(90);
    }

    // A slit 2 px wide through the plate, over the marker.
    const slit = copyOf(base);
    const slitResult = compose({
      canvas: slit,
      product: plate(PLATE.w, PLATE.h, { clear: (x) => x === 80 || x === 81 }),
      place: PLATE,
    });
    expect(slitResult.magentaPx).toBe(0);
    expect(slitResult.filledPx).toBeGreaterThanOrEqual(2 * 96 * 0.9);
    expect(magentaOutside(slit, null)).toBe(0);
  });

  it("a band deeper than 6 % (a marker drawn 20 % taller than asked) or a nudge off the marker leaves magenta-shows", () => {
    // 80 px of a 96 px marker covered: 8 px (8.3 %) above and below.
    const tall = compose({
      canvas: copyOf(base),
      product: plate(165, 80),
      place: { x: 118, y: 138 },
    });
    expect(tall.magentaPx).toBeGreaterThan(FLOOR);

    // Moved 30 % of the marker's width to the right.
    const moved = compose({
      canvas: copyOf(base),
      product: plate(PLATE.w, PLATE.h),
      place: { x: PLATE.x + 48, y: PLATE.y },
    });
    expect(moved.magentaPx).toBeGreaterThan(FLOOR);
  });

  it("a product with a hole over the marker counts the magenta that shows, above the noise floor", () => {
    const ring = plate(PLATE.w, PLATE.h, {
      clear: (x, y) => x >= 60 && x < 100 && y >= 35 && y < 65,
    });
    const result = compose({
      canvas: copyOf(base),
      product: ring,
      place: PLATE,
    });
    expect(result.magentaPx).toBeGreaterThan(FLOOR);
    expect(result.magentaPx).toBeGreaterThanOrEqual(40 * 30 * 0.8);
  });

  it("marker pixels left unfilled are counted though their colour is too blended for the marker's own test", () => {
    const faded: Rgb = [188, 120, 150];
    expect(isMarkerPixel(...faded)).toBe(false);
    const c = copyOf(base);
    paint(c, { ...MARKER, h: 10 }, faded);
    const result = compose({
      canvas: c,
      product: plate(165, 80),
      place: { x: 118, y: 140 },
    });
    // 10 px (10.4 %) uncovered above: too deep to fill.
    expect(result.magentaPx).toBeGreaterThanOrEqual(10 * 160);
  });

  it("where two edges reach a pixel, it is filled from the nearer", () => {
    // Blue to the right of the marker, green below it.
    const c = copyOf(base);
    paint(c, { x: 280, y: 0, w: 120, h: H }, [90, 110, 200]);
    paint(c, { x: 0, y: 226, w: 280, h: 134 }, [90, 180, 110]);
    compose({
      canvas: c,
      product: plate(150, 92),
      place: { x: 122, y: 129 },
    });
    // 8 px bare at the right, 5 at the bottom.
    const [, g1, b1] = at(c, 273, 224);
    expect(g1).toBeGreaterThan(b1);
    const [, g2, b2] = at(c, 278, 222);
    expect(b2).toBeGreaterThan(g2);
  });

  it("a product's soft edge over the marker mixes with the setting, not the marker", () => {
    const canvas = setting();
    // Three px short of the marker's foot; the last rows fade out.
    const product = plate(PLATE.w, PLATE.h - 6, {
      colour: () => [180, 140, 90],
    });
    const soft = [220, 180, 140];
    // An inside not quite opaque does not stop the band from filling.
    product.alpha.fill(254);
    soft.forEach((a, k) => {
      const row = product.height - soft.length + k;
      product.alpha.fill(a, row * PLATE.w, (row + 1) * PLATE.w);
    });
    const out = compose({ canvas, product, place: PLATE });
    expect(out.magentaPx).toBe(0);
    for (let k = 1; k <= 3; k++) {
      const [r, g, b] = at(canvas, 200, PLATE.y + product.height - k);
      expect((r + b) / 2 - g, `${k}`).toBeLessThan(3);
    }
  });

  it("a thin slot with soft sides is filled without the marker's colour", () => {
    const canvas = setting();
    const product = plate(PLATE.w, PLATE.h, { colour: () => [180, 140, 90] });
    const slot = [220, 160, 0, 160, 220];
    for (let y = 40; y < 60; y++) {
      slot.forEach((a, k) => {
        product.alpha[y * PLATE.w + 80 + k] = a;
      });
    }
    compose({ canvas, product, place: PLATE });
    for (let k = 0; k < slot.length; k++) {
      const [r, g, b] = at(canvas, PLATE.x + 80 + k, PLATE.y + 50);
      expect((r + b) / 2 - g, `${k}`).toBeLessThan(3);
    }
  });

  it("a pink product's own pixels are never counted", () => {
    const pink = plate(PLATE.w, PLATE.h, { colour: () => [230, 30, 200] });
    expect(isMarkerPixel(230, 30, 200)).toBe(true);
    const result = compose({
      canvas: copyOf(base),
      product: pink,
      place: PLATE,
    });
    expect(result.magentaPx).toBe(0);
  });

  it("with covering, a dark bar across the marker stays in front of the product over the marker's whole width; with nothing, the product covers it", () => {
    const BAR: Rgb = [40, 36, 32];
    const bar = { x: 100, y: 170, w: 200, h: 12 };
    const barred = setting();
    paint(barred, bar, BAR);
    // The marker's mask leaves the bar out.
    const mask = maskOf(W, H, [
      { x: MARKER.x, y: MARKER.y, w: MARKER.w, h: bar.y - MARKER.y },
      {
        x: MARKER.x,
        y: bar.y + bar.h,
        w: MARKER.w,
        h: MARKER.y + MARKER.h - (bar.y + bar.h),
      },
    ]);
    const product = plate(PLATE.w, PLATE.h);

    const covering = copyOf(barred);
    compose({
      canvas: covering,
      product,
      place: PLATE,
      mask,
      front: "covering",
    });
    const nothing = copyOf(barred);
    compose({ canvas: nothing, product, place: PLATE, mask, front: "nothing" });
    for (let y = bar.y; y < bar.y + bar.h; y++) {
      for (let x = MARKER.x; x < MARKER.x + MARKER.w; x++) {
        const got = at(covering, x, y);
        for (const k of [0, 1, 2]) {
          expect(Math.abs(got[k] - BAR[k])).toBeLessThanOrEqual(1);
        }
        const i = ((y - PLATE.y) * PLATE.w + (x - PLATE.x)) * 3;
        expect(at(nothing, x, y)).toEqual([
          product.rgb[i],
          product.rgb[i + 1],
          product.rgb[i + 2],
        ]);
      }
    }
  });

  it("past its deadline the pass stops with MountTimeout", () => {
    const input = {
      canvas: copyOf(base),
      markerMask: maskOf(W, H, [MARKER]),
      quad: cornersOf(MARKER),
      product: plate(PLATE.w, PLATE.h),
      at: { x: PLATE.x, y: PLATE.y },
      gain: [1, 1, 1] as [number, number, number],
      front: "nothing" as const,
      shadow: SHADOW,
    };
    expect(() => composeMount({ ...input, deadline: 0, now: () => 1 })).toThrow(
      MountTimeout,
    );
    let t = 0;
    expect(() =>
      composeMount({
        ...input,
        canvas: copyOf(base),
        deadline: 50,
        now: () => t++,
      }),
    ).toThrow(MountTimeout);
    expect(new MountTimeout()).toBeInstanceOf(Error);
    expect(
      composeMount({
        ...input,
        canvas: copyOf(base),
        deadline: Number.POSITIVE_INFINITY,
      }).magentaPx,
    ).toBe(0);
  });
});

describe("growMask", () => {
  const MAGENTA: Rgb = [255, 0, 255];
  const GREY: Rgb = [128, 128, 128];

  it("grows the marker's mask into the marker-coloured pixels touching it, one pixel a pass, up to its passes", () => {
    const c = canvasOf(40, 20, GREY);
    // The marker painted 6 px wider on the right than its mask says.
    paint(c, { x: 10, y: 5, w: 16, h: 10 }, MAGENTA);
    const mask = maskOf(40, 20, [{ x: 10, y: 5, w: 10, h: 10 }]);
    growMask(c, mask, 4);
    for (let x = 20; x < 24; x++) expect(mask[10 * 40 + x]).toBe(255);
    // Four passes: the last two marker columns are left out.
    expect(mask[10 * 40 + 24]).toBe(0);
    expect(mask[10 * 40 + 25]).toBe(0);
    // Never into a pixel that is not marker-coloured.
    expect(mask[10 * 40 + 9]).toBe(0);
    expect(mask[4 * 40 + 15]).toBe(0);
  });

  it("an empty mask stays empty, and a canvas with nothing to grow into is unchanged", () => {
    const c = canvasOf(20, 20, MAGENTA);
    const empty = new Uint8Array(20 * 20);
    growMask(c, empty, 4);
    expect(empty.every((v) => v === 0)).toBe(true);

    const grey = canvasOf(20, 20, GREY);
    const mask = maskOf(20, 20, [{ x: 5, y: 5, w: 4, h: 4 }]);
    const before = mask.slice();
    growMask(grey, mask, 4);
    expect(mask).toEqual(before);
  });
});

describe("growFringe", () => {
  const RASPBERRY: Rgb = [168, 22, 68];
  const WOOD: Rgb = [120, 72, 46];
  const mix = (a: Rgb, b: Rgb, t: number): Rgb =>
    [0, 1, 2].map((k) => Math.round(a[k] * t + b[k] * (1 - t))) as Rgb;
  const BOX = { x: 40, y: 40, w: 60, h: 40 };

  // A marker whose edge fades into the surface over `soft` px on every side.
  function softMarker(surface: Rgb, soft: number): Canvas {
    const c = canvasOf(140, 120, surface);
    for (let d = soft; d >= 1; d--) {
      paint(
        c,
        { x: BOX.x - d, y: BOX.y - d, w: BOX.w + 2 * d, h: BOX.h + 2 * d },
        mix(RASPBERRY, surface, 1 - d / (soft + 1)),
      );
    }
    paint(c, BOX, RASPBERRY);
    return c;
  }

  it("takes in the marker's blended edge on a pale wall and on dark wood, and stops at the clean surface", () => {
    for (const surface of [WALL, WOOD]) {
      const c = softMarker(surface, 5);
      const mask = maskOf(140, 120, [BOX]);
      growFringe(c, mask, 10);
      for (const [dx, dy] of [
        [-4, 20],
        [63, 20],
        [30, -4],
        [30, 43],
      ]) {
        expect(mask[(BOX.y + dy) * 140 + BOX.x + dx]).toBe(255);
      }
      // One pixel past the last tinted one at most.
      for (const [dx, dy] of [
        [-8, 20],
        [67, 20],
        [30, -8],
        [30, 47],
      ]) {
        expect(mask[(BOX.y + dy) * 140 + BOX.x + dx]).toBe(0);
      }
    }
  });

  it("takes in a pale pink highlight on brown and a crimson shade", () => {
    for (const [surface, edge] of [
      [
        [104, 59, 28],
        [241, 142, 153],
      ],
      [
        [98, 44, 23],
        [134, 9, 39],
      ],
    ] as [Rgb, Rgb][]) {
      const c = canvasOf(140, 120, surface);
      paint(c, { x: 37, y: 37, w: 66, h: 46 }, edge);
      paint(c, BOX, RASPBERRY);
      const mask = maskOf(140, 120, [BOX]);
      growFringe(c, mask, 10);
      expect(mask[60 * 140 + 37]).toBe(255);
      expect(mask[82 * 140 + 70]).toBe(255);
    }
  });

  it("reaches the tinted rim past a white glint, along a rounded corner too", () => {
    const c = canvasOf(140, 120, [120, 72, 46]);
    const disc = (r: number, colour: Rgb) => {
      for (let y = 0; y < 120; y++) {
        for (let x = 0; x < 140; x++) {
          if (Math.hypot(x - 70, y - 60) <= r)
            c.rgb.set(colour, (y * 140 + x) * 3);
        }
      }
    };
    disc(30, [137, 86, 96]);
    disc(28, [241, 209, 214]);
    disc(26, RASPBERRY);
    const mask = new Uint8Array(140 * 120);
    for (let i = 0; i < mask.length; i++) {
      if (c.rgb[3 * i] === RASPBERRY[0]) mask[i] = 255;
    }
    growFringe(c, mask, 10);
    for (let i = 0; i < mask.length; i++) {
      if (c.rgb[3 * i] !== 120) expect(mask[i]).toBe(255);
    }
  });

  it("closes a speck inside the marker, and leaves a bar in front of it", () => {
    const c = canvasOf(140, 120, WALL);
    paint(c, BOX, RASPBERRY);
    const speck = { x: 60, y: 50, w: 2, h: 2 };
    const bar = { x: 80, y: 40, w: 8, h: 40 };
    paint(c, speck, [235, 150, 175]);
    paint(c, bar, [60, 60, 60]);
    const mask = maskOf(140, 120, [BOX]);
    for (const b of [speck, bar]) {
      for (let y = b.y; y < b.y + b.h; y++) {
        for (let x = b.x; x < b.x + b.w; x++) mask[y * 140 + x] = 0;
      }
    }
    growFringe(c, mask, 10);
    expect(mask[50 * 140 + 60]).toBe(255);
    expect(mask[51 * 140 + 61]).toBe(255);
    expect(mask[60 * 140 + 84]).toBe(0);
  });

  it("takes one pixel and no more of the marker's grey shadow, a red object touching it and a clean surface", () => {
    const onePast = maskOf(140, 120, [
      { x: BOX.x - 1, y: BOX.y - 1, w: BOX.w + 2, h: BOX.h + 2 },
    ]);
    for (const beside of [
      mix(WALL, [0, 0, 0], 0.55),
      [170, 40, 30] as Rgb,
      WALL,
    ]) {
      const c = canvasOf(140, 120, WALL);
      paint(c, { x: 0, y: BOX.y + BOX.h, w: 140, h: 40 }, beside);
      paint(c, BOX, RASPBERRY);
      const mask = maskOf(140, 120, [BOX]);
      growFringe(c, mask, 10);
      expect(mask).toEqual(onePast);
    }
    // A shadow that ends within reach is still the wall's own colour.
    const c = canvasOf(140, 120, WALL);
    paint(
      c,
      { x: BOX.x, y: BOX.y + BOX.h, w: BOX.w, h: 5 },
      mix(WALL, [0, 0, 0], 0.55),
    );
    paint(c, BOX, RASPBERRY);
    const mask = maskOf(140, 120, [BOX]);
    growFringe(c, mask, 10);
    expect(mask).toEqual(onePast);
  });

  it("by the canvas's edge too, the tinted rim is taken; an empty mask is no trouble", () => {
    const c = canvasOf(140, 120, WALL);
    const near = { x: 8, y: 40, w: 60, h: 40 };
    paint(c, { x: 6, y: 38, w: 64, h: 44 }, mix(RASPBERRY, WALL, 0.4));
    paint(c, near, RASPBERRY);
    const mask = maskOf(140, 120, [near]);
    growFringe(c, mask, 10);
    expect(mask[60 * 140 + 6]).toBe(255);
    expect(mask[60 * 140 + 4]).toBe(0);
    const empty = new Uint8Array(140 * 120);
    growFringe(c, empty, 10);
    expect(empty.every((v) => v === 0)).toBe(true);
  });

  it("on mahogany, burgundy, purple or pink it takes one pixel of the surface and no more", () => {
    for (const surface of [
      [62, 22, 27],
      [120, 30, 50],
      [110, 50, 190],
      [225, 160, 180],
    ] as Rgb[]) {
      const c = canvasOf(140, 120, surface);
      paint(c, BOX, RASPBERRY);
      const mask = maskOf(140, 120, [BOX]);
      growFringe(c, mask, 10);
      expect(mask[60 * 140 + BOX.x - 1]).toBe(255);
      expect(mask[60 * 140 + BOX.x - 2]).toBe(0);
    }
  });

  it("leaves a wire, a twig and a copper thread 3 px wide in front of the marker", () => {
    for (const thing of [
      [40, 40, 40],
      [90, 55, 40],
      [170, 105, 70],
    ] as Rgb[]) {
      const c = canvasOf(140, 120, WALL);
      paint(c, BOX, RASPBERRY);
      paint(c, { x: 70, y: 30, w: 3, h: 60 }, thing);
      const mask = maskOf(140, 120, [
        { x: 40, y: 40, w: 30, h: 40 },
        { x: 73, y: 40, w: 27, h: 40 },
      ]);
      growFringe(c, mask, 10);
      for (const x of [70, 71, 72]) expect(mask[60 * 140 + x]).toBe(0);
    }
  });
});
