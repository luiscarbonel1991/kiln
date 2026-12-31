import { describe, expect, it } from "vitest";
import { clearReflection } from "@/domain/marker-reflection";
import type { RgbImage } from "@/domain/mount-pixels";
import type { PixelRect } from "@/domain/qc-pixels";

// Settings drawn here: a magenta marker standing on a surface, whose colour
// each case gives by the pixel's place and its distance below the marker.

type Rgb = [number, number, number];

const W = 400;
const H = 500;
const MARKER: Rgb = [198, 52, 111];
const BOX: PixelRect = { x: 120, y: 120, w: 160, h: 120 };
const FOOT = BOX.y + BOX.h;
const MARBLE: Rgb = [226, 224, 222];

const mix = (a: Rgb, b: Rgb, t: number): Rgb =>
  a.map((v, k) => Math.round(v * (1 - t) + b[k] * t)) as Rgb;

function setting(colour: (x: number, y: number) => Rgb): {
  canvas: RgbImage;
  mask: Uint8Array;
} {
  const rgb = new Uint8Array(W * H * 3);
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const inside = x >= BOX.x && x < BOX.x + BOX.w && y >= BOX.y && y < FOOT;
      rgb.set(inside ? MARKER : colour(x, y), 3 * i);
      if (inside) mask[i] = 255;
    }
  }
  return { canvas: { width: W, height: H, rgb }, mask };
}

const at = (c: RgbImage, x: number, y: number): Rgb => {
  const i = 3 * (y * W + x);
  return [c.rgb[i], c.rgb[i + 1], c.rgb[i + 2]];
};
// Magenta is green missing.
const pink = ([r, g, b]: Rgb) => (r + b) / 2 - g;
const light = ([r, g, b]: Rgb) => r + g + b;
const under = (x: number, y: number) =>
  y >= FOOT && x >= BOX.x && x < BOX.x + BOX.w;
// The marker seen in what it stands on, gone 90 px below it.
const faded = (y: number, most = 0.15) =>
  most * Math.max(0, 1 - (y - FOOT) / 90);

function cleared(colour: (x: number, y: number) => Rgb) {
  const { canvas, mask } = setting(colour);
  const before = canvas.rgb.slice();
  clearReflection(canvas, mask);
  return { canvas, before: { ...canvas, rgb: before } };
}

describe("the marker's reflection", () => {
  it("is taken out of a pale surface, and the surface keeps its brightness", () => {
    const { canvas, before } = cleared((x, y) =>
      under(x, y) ? mix(MARBLE, MARKER, faded(y)) : MARBLE,
    );
    for (const y of [FOOT, FOOT + 5, FOOT + 20, FOOT + 50, FOOT + 80]) {
      const now = at(canvas, 200, y);
      expect(pink(now), `${y}`).toBeLessThan(2);
      expect(Math.abs(light(now) - light(at(before, 200, y)))).toBeLessThan(4);
    }
    expect(pink(at(before, 200, FOOT + 5))).toBeGreaterThan(9);
  });

  it("is taken out across a dark vein, which stays as dark", () => {
    const vein = (y: number) => y >= FOOT + 24 && y < FOOT + 28;
    const { canvas, before } = cleared((x, y) => {
      const stone: Rgb = vein(y) ? [84, 83, 82] : MARBLE;
      return under(x, y) ? mix(stone, MARKER, faded(y)) : stone;
    });
    for (const y of [FOOT + 15, FOOT + 25, FOOT + 40]) {
      expect(pink(at(canvas, 200, y)), `${y}`).toBeLessThan(3);
    }
    expect(
      Math.abs(
        light(at(canvas, 200, FOOT + 25)) - light(at(before, 200, FOOT + 25)),
      ),
    ).toBeLessThan(4);
  });

  // A vein that runs out from the marker and ends within the reflection.
  const vein = (x: number, y: number, half: number) =>
    Math.abs(x - 200) <= half && y >= FOOT && y < FOOT + 30;
  const added = (stone: Rgb, light: number): Rgb =>
    [stone[0] + light / 2, stone[1] - light / 4, stone[2]].map(
      Math.round,
    ) as Rgb;

  it("is taken out where a wide dark vein ends, and leaves no pink there", () => {
    const { canvas } = cleared((x, y) =>
      added(
        vein(x, y, 6) ? [130, 129, 128] : MARBLE,
        under(x, y) ? 32 * faded(y, 1) : 0,
      ),
    );
    for (const y of [FOOT + 10, FOOT + 27, FOOT + 29, FOOT + 32]) {
      expect(pink(at(canvas, 195, y)), `${y}`).toBeLessThan(4);
    }
  });

  it("leaves no speck where a thin vein that took more of it ends", () => {
    const { canvas } = cleared((x, y) =>
      added(MARBLE, vein(x, y, 1) ? 44 : under(x, y) ? 32 * faded(y, 1) : 0),
    );
    for (const [x, y] of [
      [198, FOOT + 29],
      [200, FOOT + 31],
      [202, FOOT + 29],
    ]) {
      expect(pink(at(canvas, x, y)), `${x},${y}`).toBeLessThan(3);
    }
  });

  it("is taken down to a blush surface's own pink, and no further", () => {
    const blush: Rgb = [224, 204, 210];
    const { canvas } = cleared((x, y) =>
      under(x, y) ? mix(blush, MARKER, faded(y, 0.08)) : blush,
    );
    const own = pink(blush);
    for (const y of [FOOT + 5, FOOT + 30, FOOT + 70]) {
      expect(Math.abs(pink(at(canvas, 200, y)) - own), `${y}`).toBeLessThan(3);
    }
  });

  it("leaves the marker itself alone", () => {
    const { canvas } = cleared((x, y) =>
      under(x, y) ? mix(MARBLE, MARKER, faded(y)) : MARBLE,
    );
    expect(at(canvas, 200, 180)).toEqual(MARKER);
    expect(at(canvas, BOX.x, FOOT - 1)).toEqual(MARKER);
  });
});

describe("what is pink itself keeps its colour", () => {
  const untouched = (
    colour: (x: number, y: number) => Rgb,
    points: number[][],
  ) => {
    const { canvas, before } = cleared(colour);
    for (const [x, y] of points) {
      const was = at(before, x, y);
      const now = at(canvas, x, y);
      for (const k of [0, 1, 2]) {
        expect(Math.abs(now[k] - was[k]), `${x},${y}`).toBeLessThanOrEqual(1);
      }
    }
  };

  it("a blush wall all round the marker", () => {
    untouched(
      () => [224, 204, 210],
      [
        [200, FOOT + 5],
        [100, 180],
        [200, 100],
        [300, 300],
      ],
    );
  });

  it("a blush cloth the marker stands on, with a white wall past its hem", () => {
    untouched(
      (x, y) =>
        y >= FOOT - 20 && y < FOOT + 60 && x > 60 && x < 340
          ? [224, 204, 210]
          : MARBLE,
      [
        [200, FOOT + 5],
        [200, FOOT + 40],
        [90, FOOT + 10],
        [200, FOOT + 57],
      ],
    );
  });

  it("a pale pink flower past clean surface", () => {
    untouched(
      (x, y) =>
        (x - 200) ** 2 + (y - FOOT - 50) ** 2 < 15 ** 2
          ? [232, 196, 212]
          : MARBLE,
      [
        [200, FOOT + 50],
        [208, FOOT + 45],
      ],
    );
  });

  it("the corner of that cloth, far from the marker", () => {
    untouched(
      (x, y) =>
        y >= FOOT - 20 && y < FOOT + 60 && x > 60 && x < 340
          ? [224, 190, 200]
          : MARBLE,
      [
        [64, FOOT - 16],
        [64, FOOT + 56],
        [336, FOOT + 56],
      ],
    );
  });

  it("a petal touching the marker, its edge out of focus", () => {
    const petal: Rgb = [232, 180, 200];
    untouched(
      (x, y) => {
        const out = Math.hypot(x - 200, y - FOOT - 20) - 25;
        return mix(petal, MARBLE, Math.min(1, Math.max(0, out / 25)));
      },
      [
        [200, FOOT + 6],
        [200, FOOT + 30],
        [212, FOOT + 40],
      ],
    );
  });

  it("a ribbon narrower than a cell, running out through the reflection", () => {
    const ribbon: Rgb = [224, 140, 176];
    untouched(
      (x, y) =>
        x === 201 && y >= FOOT
          ? ribbon
          : under(x, y)
            ? mix(MARBLE, MARKER, faded(y))
            : MARBLE,
      [
        [201, FOOT + 6],
        [201, FOOT + 40],
      ],
    );
  });

  it("a strong pink thing touching the marker", () => {
    untouched(
      (x, y) =>
        y >= FOOT && y < FOOT + 40 && x > 150 && x < 230
          ? [214, 120, 160]
          : MARBLE,
      [
        [190, FOOT + 6],
        [190, FOOT + 30],
      ],
    );
  });

  it("oak whose warmth fades away from the marker", () => {
    untouched(
      (_x, y) =>
        y >= FOOT
          ? mix([186, 128, 92], [186, 142, 96], Math.min(1, (y - FOOT) / 90))
          : MARBLE,
      [
        [200, FOOT + 6],
        [200, FOOT + 40],
      ],
    );
  });

  it.each<[string, Rgb]>([
    ["oak", [186, 138, 92]],
    ["mahogany", [110, 48, 40]],
    ["copper", [184, 115, 80]],
    ["terracotta", [190, 110, 85]],
    ["brick", [170, 100, 85]],
  ])("%s under the marker", (_, colour) => {
    untouched(
      (_x, y) =>
        y >= FOOT
          ? (colour.map((v) => Math.round(v * (1 - (y - FOOT) / 900))) as Rgb)
          : MARBLE,
      [
        [200, FOOT + 6],
        [200, FOOT + 40],
        [200, FOOT + 90],
      ],
    );
  });
});

describe("the pass itself", () => {
  it("a black patch in the reflection changes nothing around it", () => {
    const black = (x: number, y: number) =>
      x >= 180 && x < 210 && y >= FOOT + 20 && y < FOOT + 50;
    const { canvas } = cleared((x, y) =>
      black(x, y)
        ? [0, 0, 0]
        : under(x, y)
          ? mix(MARBLE, MARKER, faded(y))
          : MARBLE,
    );
    expect(at(canvas, 195, FOOT + 35)).toEqual([0, 0, 0]);
    for (const [x, y] of [
      [195, FOOT + 10],
      [195, FOOT + 60],
      [240, FOOT + 30],
      [150, FOOT + 80],
    ]) {
      expect(light(at(canvas, x, y)), `${x},${y}`).toBeGreaterThan(550);
      expect(pink(at(canvas, x, y)), `${x},${y}`).toBeLessThan(3);
    }
  });

  it("does nothing without a marker", () => {
    const { canvas } = setting(() => MARBLE);
    const before = canvas.rgb.slice();
    clearReflection(canvas, new Uint8Array(W * H));
    expect(canvas.rgb).toEqual(before);
  });

  it("stops when its check throws", () => {
    const { canvas, mask } = setting(() => MARBLE);
    expect(() =>
      clearReflection(canvas, mask, () => {
        throw new Error("out of time");
      }),
    ).toThrow("out of time");
  });

  it("clears the same reflection in a marker by the picture's edge", () => {
    const rgb = new Uint8Array(W * H * 3);
    const mask = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const inside = x < 160 && y < 120;
        const t =
          x < 160 && y >= 120 ? 0.15 * Math.max(0, 1 - (y - 120) / 90) : 0;
        rgb.set(inside ? MARKER : mix(MARBLE, MARKER, t), 3 * i);
        if (inside) mask[i] = 255;
      }
    }
    const canvas = { width: W, height: H, rgb };
    clearReflection(canvas, mask);
    for (const x of [0, 80]) expect(pink(at(canvas, x, 130))).toBeLessThan(2);
  });
});
