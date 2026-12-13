import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { describe, expect, it } from "vitest";
import {
  compareLetterforms,
  inkComponents,
  type Letterform,
  labelComponents,
  letterform,
  type RgbaImage,
  stackedRun,
} from "@/domain/qc-pixels";

const FONTS = ["HankenGrotesk-Regular.ttf", "HankenGrotesk-Bold.ttf"].map((f) =>
  join(process.cwd(), "assets", "fonts", f),
);

function image(body: string, size = 512, ground = "#e9e4dc"): RgbaImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="${ground}"/>${body}</svg>`;
  const out = new Resvg(svg, {
    font: { fontFiles: FONTS, loadSystemFonts: false },
  }).render();
  return { width: out.width, height: out.height, pixels: out.pixels };
}

const glyphs = (
  text: string,
  x: number,
  y: number,
  size: number,
  { weight = 400, fill = "#1b1b1b" } = {},
) =>
  `<text x="${x}" y="${y}" font-family="Hanken Grotesk" font-weight="${weight}" font-size="${size}" fill="${fill}">${text}</text>`;

// The ink box of a rendered line, found the way OCR would hand it over.
function inkBox(img: RgbaImage, ink: string) {
  const parts = inkComponents(img, ink).filter((c) => c.area > 20);
  const x = Math.min(...parts.map((c) => c.x));
  const y = Math.min(...parts.map((c) => c.y));
  const right = Math.max(...parts.map((c) => c.x + c.w));
  const bottom = Math.max(...parts.map((c) => c.y + c.h));
  const pad = 6;
  return {
    x: x - pad,
    y: y - pad,
    w: right - x + 2 * pad,
    h: bottom - y + 2 * pad,
  };
}

describe("stackedRun", () => {
  it("finds one character per piece stacked in a column, past a dark block beside it", () => {
    const img = image(
      `${glyphs("2", 130, 150, 100)}${glyphs("0", 130, 290, 100)}${glyphs("5", 130, 430, 100)}<rect x="360" y="260" width="120" height="200" fill="#1b1b1b"/>`,
    );
    const run = stackedRun(inkComponents(img, "#1B1B1B"), 3, img.height);
    expect(run).toHaveLength(3);
    expect(run?.map((c) => c.y)).toEqual(
      [...(run ?? [])].map((c) => c.y).sort((a, b) => a - b),
    );
    for (const c of run ?? []) expect(c.x).toBeLessThan(250);
  });

  it("finds no stack in a row of characters, nor more pieces than there are", () => {
    const row = image(glyphs("205", 120, 300, 120));
    expect(stackedRun(inkComponents(row, "#1B1B1B"), 3, row.height)).toBeNull();
    const two = image(
      `${glyphs("2", 130, 180, 100)}${glyphs("0", 130, 320, 100)}`,
    );
    expect(stackedRun(inkComponents(two, "#1B1B1B"), 3, two.height)).toBeNull();
    expect(stackedRun([], 1, 512)).toBeNull();
  });
});

describe("letterform", () => {
  const measure = (img: RgbaImage, ink: string) =>
    letterform(img, inkBox(img, ink)) as Letterform;

  it("reads the same stroke and width at any size", () => {
    const big = measure(image(glyphs("205", 60, 330, 200)), "#1B1B1B");
    const small = measure(image(glyphs("205", 150, 300, 90)), "#1B1B1B");
    expect(Math.abs(small.stroke / big.stroke - 1)).toBeLessThan(0.15);
    expect(Math.abs(small.width / big.width - 1)).toBeLessThan(0.1);
    expect(big.height).toBeGreaterThan(small.height * 2);
  });

  it("measures light letters on a dark face as it does dark on light", () => {
    const dark = measure(image(glyphs("205", 90, 320, 160)), "#1B1B1B");
    const light = measure(
      image(glyphs("205", 90, 320, 160, { fill: "#f4f1ea" }), 512, "#1b1b1b"),
      "#F4F1EA",
    );
    expect(Math.abs(light.stroke / dark.stroke - 1)).toBeLessThan(0.15);
    expect(Math.abs(light.width / dark.width - 1)).toBeLessThan(0.1);
  });

  // Light engraving on a dark, textured face (slate, 2026-11-12): three real
  // takes that read well failed on a stroke the texture had thinned.
  const DARK = "#1b1b1b";
  const LIGHT = "#d9d6cf";
  const engraved = (extra = "") =>
    image(`${glyphs("205", 90, 320, 160, { fill: LIGHT })}${extra}`, 512, DARK);
  const roomy = (img: RgbaImage) => {
    const box = inkBox(engraved(), "#D9D6CF");
    const pad = 26;
    return letterform(img, {
      x: box.x - pad,
      y: box.y - pad,
      w: box.w + 2 * pad,
      h: box.h + 2 * pad,
    }) as Letterform;
  };

  it("does not count specks of the ground around the letters as ink", () => {
    const clean = roomy(engraved());
    const box = inkBox(engraved(), "#D9D6CF");
    const specks = Array.from({ length: 24 }, (_, i) => {
      const x = box.x + 10 + i * ((box.w - 20) / 23);
      const y = i % 2 === 0 ? box.y - 18 : box.y + box.h + 18;
      return `<circle cx="${x}" cy="${y}" r="2.5" fill="${LIGHT}"/>`;
    }).join("");
    const speckled = roomy(engraved(specks));
    expect(speckled.height).toBe(clean.height);
    expect(Math.abs(speckled.stroke / clean.stroke - 1)).toBeLessThan(0.05);
    expect(Math.abs(speckled.width / clean.width - 1)).toBeLessThan(0.05);
  });

  it("reads a stroke whole through the grain a close shot shows inside it", () => {
    const clean = roomy(engraved());
    const box = inkBox(engraved(), "#D9D6CF");
    const grain: string[] = [];
    for (let y = box.y; y < box.y + box.h; y += 5) {
      for (let x = box.x + (y % 2) * 3; x < box.x + box.w; x += 5) {
        grain.push(`<circle cx="${x}" cy="${y}" r="1.4" fill="${DARK}"/>`);
      }
    }
    const grainy = roomy(engraved(grain.join("")));
    expect(Math.abs(grainy.stroke / clean.stroke - 1)).toBeLessThan(0.2);
    expect(Math.abs(grainy.width / clean.width - 1)).toBeLessThan(0.05);
  });

  it("is null for a box with nothing to read", () => {
    const blank = image("");
    expect(letterform(blank, { x: 10, y: 10, w: 200, h: 80 })).toBeNull();
    expect(letterform(blank, { x: 10, y: 10, w: 2, h: 2 })).toBeNull();
  });
});

describe("compareLetterforms", () => {
  const measure = (weight: number, size: number) => {
    const img = image(glyphs("205", 80, 330, size, { weight }));
    return letterform(img, inkBox(img, "#1B1B1B")) as Letterform;
  };

  it("passes the same font at another size and fails a heavier weight", () => {
    const reference = measure(400, 180);
    expect(compareLetterforms(measure(400, 110), reference)).toMatchObject({
      strokeOk: true,
      widthOk: true,
    });
    const bold = compareLetterforms(measure(700, 180), reference);
    expect(bold?.strokeOk).toBe(false);
    expect(bold?.take.stroke).toBeGreaterThan(bold?.reference.stroke ?? 1);
  });

  it("passes the same font seen from above, where the letters are shorter", () => {
    const reference = measure(400, 180);
    const img = image(
      `<g transform="translate(0 90) scale(1 0.72)">${glyphs("205", 80, 330, 180)}</g>`,
    );
    const above = letterform(img, inkBox(img, "#1B1B1B")) as Letterform;
    // Shorter letters: stroke and width both grow against the height.
    expect(above.stroke / reference.stroke).toBeGreaterThan(1.25);
    expect(compareLetterforms(above, reference)?.strokeOk).toBe(true);
    const boldImg = image(
      `<g transform="translate(0 90) scale(1 0.72)">${glyphs("205", 80, 330, 180, { weight: 700 })}</g>`,
    );
    const boldAbove = letterform(
      boldImg,
      inkBox(boldImg, "#1B1B1B"),
    ) as Letterform;
    expect(compareLetterforms(boldAbove, reference)?.strokeOk).toBe(false);
  });

  it("does not compare letters too small for their stroke to be told apart", () => {
    const reference = measure(400, 180);
    expect(
      compareLetterforms({ ...reference, height: 20 }, reference),
    ).toBeNull();
    expect(
      compareLetterforms({ ...reference, height: 40 }, reference),
    ).not.toBeNull();
  });
});

describe("labelComponents", () => {
  // An 8 x 6 mask: a 4 x 2 block, an L of three pixels touching only at
  // their corners, and one pixel on its own.
  const W = 8;
  const H = 6;
  const on = [
    [1, 1],
    [2, 1],
    [3, 1],
    [4, 1],
    [1, 2],
    [2, 2],
    [3, 2],
    [4, 2],
    [6, 4],
    [7, 4],
    [7, 5],
    [0, 5],
  ];
  const mask = new Uint8Array(W * H);
  for (const [x, y] of on) mask[y * W + x] = 1;

  it("labelling a mask gives each 8-connected blob its box, area and four extreme pixels", () => {
    const { labels, components } = labelComponents(mask, W, H);
    expect(labels).toHaveLength(W * H);
    expect(components).toHaveLength(3);
    const byBox = (x: number, y: number) => {
      const c = components.find(
        (k: { x: number; y: number }) => k.x === x && k.y === y,
      );
      if (!c) throw new Error(`no blob at ${x},${y}`);
      return c;
    };
    const block = byBox(1, 1);
    expect(block).toMatchObject({ x: 1, y: 1, w: 4, h: 2, area: 8 });
    expect(block.extremes).toEqual({
      tl: [1, 1],
      tr: [4, 1],
      br: [4, 2],
      bl: [1, 2],
    });
    const corner = byBox(6, 4);
    expect(corner).toMatchObject({ x: 6, y: 4, w: 2, h: 2, area: 3 });
    expect(corner.extremes.tl).toEqual([6, 4]);
    expect(corner.extremes.tr).toEqual([7, 4]);
    expect(corner.extremes.br).toEqual([7, 5]);
    const lone = byBox(0, 5);
    expect(lone).toMatchObject({ w: 1, h: 1, area: 1 });
    expect(lone.extremes).toEqual({
      tl: [0, 5],
      tr: [0, 5],
      br: [0, 5],
      bl: [0, 5],
    });

    // Each pixel carries its blob's label; the ground carries none of them.
    const labelAt = (x: number, y: number) => labels[y * W + x];
    for (const [x, y] of on.slice(0, 8))
      expect(labelAt(x, y)).toBe(block.label);
    for (const [x, y] of on.slice(8, 11)) {
      expect(labelAt(x, y)).toBe(corner.label);
    }
    expect(labelAt(0, 5)).toBe(lone.label);
    expect(new Set([block.label, corner.label, lone.label]).size).toBe(3);
    const ids = new Set(components.map((c: { label: number }) => c.label));
    for (let i = 0; i < W * H; i++) {
      if (!mask[i]) expect(ids.has(labels[i])).toBe(false);
    }
  });

  it("a check passed in runs as the pass goes, and its throw stops it", () => {
    const size = 200;
    const full = new Uint8Array(size * size).fill(1);
    let calls = 0;
    labelComponents(full, size, size, () => {
      calls++;
    });
    expect(calls).toBeGreaterThan(0);

    class Stop extends Error {}
    expect(() =>
      labelComponents(full, size, size, () => {
        throw new Stop("past its time");
      }),
    ).toThrow(Stop);
  });
});
