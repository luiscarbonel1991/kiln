import { Resvg } from "@resvg/resvg-js";
import { describe, expect, it } from "vitest";
import {
  findMarker,
  isMarkerPixel,
  MarkerTimeout,
} from "@/domain/marker-pixels";
import type { PixelRect, RgbaImage } from "@/domain/qc-pixels";
import { drawMockSetting } from "@/providers/mock/setting";

type Rgb = [number, number, number];

const hex = (h: string): Rgb =>
  [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as Rgb;

// A warm room: a wall shading from #efe6d8 to #e2d6c3, a floor band over the
// bottom 22 % (#b9a183).
function room(width: number, height: number): RgbaImage {
  const pixels = new Uint8Array(width * height * 4);
  const top = hex("#efe6d8");
  const bottom = hex("#e2d6c3");
  const floor = hex("#b9a183");
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1);
    const c: Rgb =
      y >= height * 0.78
        ? floor
        : (top.map((v, i) => Math.round(v + (bottom[i] - v) * t)) as Rgb);
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      pixels[i] = c[0];
      pixels[i + 1] = c[1];
      pixels[i + 2] = c[2];
      pixels[i + 3] = 255;
    }
  }
  return { width, height, pixels };
}

function paint(
  img: RgbaImage,
  box: PixelRect,
  colour: (x: number, y: number) => Rgb,
  alpha = 1,
) {
  for (
    let y = Math.max(0, box.y);
    y < Math.min(img.height, box.y + box.h);
    y++
  ) {
    for (
      let x = Math.max(0, box.x);
      x < Math.min(img.width, box.x + box.w);
      x++
    ) {
      const i = 4 * (y * img.width + x);
      const c = colour(x, y);
      for (let k = 0; k < 3; k++) {
        img.pixels[i + k] = Math.round(
          img.pixels[i + k] * (1 - alpha) + c[k] * alpha,
        );
      }
    }
  }
}

// A matte magenta face shaded from full brightness at its top to about 60 %
// at its bottom (hue about 305 degrees, saturation above 0.9).
const shaded =
  (box: PixelRect) =>
  (_x: number, y: number): Rgb => {
    const v = 255 - Math.round((102 * (y - box.y)) / Math.max(1, box.h - 1));
    return [v, Math.round(v * 0.06), Math.round(v * 0.92)];
  };

// The marker with its soft brown shadow beneath it, offset down and right.
function marker(img: RgbaImage, box: PixelRect) {
  const brown = hex("#5a4632");
  const dx = Math.round(img.width * 0.012);
  const dy = Math.round(img.height * 0.015);
  const blur = Math.round(img.width * 0.01);
  for (let ring = blur; ring >= 0; ring--) {
    paint(
      img,
      {
        x: box.x + dx - ring,
        y: box.y + dy - ring,
        w: box.w + 2 * ring,
        h: box.h + 2 * ring,
      },
      () => brown,
      0.35 / (blur + 1),
    );
  }
  paint(img, box, shaded(box));
}

const near = (got: number, want: number, tolerance: number) =>
  expect(Math.abs(got - want)).toBeLessThanOrEqual(tolerance);

function expectBox(got: PixelRect | undefined, want: PixelRect, tolerance = 2) {
  if (!got) throw new Error("no box");
  near(got.x, want.x, tolerance);
  near(got.y, want.y, tolerance);
  near(got.x + got.w, want.x + want.w, tolerance);
  near(got.y + got.h, want.y + want.h, tolerance);
}

function expectCorners(
  got: Record<"tl" | "tr" | "br" | "bl", [number, number]> | undefined,
  box: PixelRect,
  tolerance = 3,
) {
  if (!got) throw new Error("no corners");
  const right = box.x + box.w - 1;
  const bottom = box.y + box.h - 1;
  const want = {
    tl: [box.x, box.y],
    tr: [right, box.y],
    br: [right, bottom],
    bl: [box.x, bottom],
  } as const;
  for (const k of ["tl", "tr", "br", "bl"] as const) {
    near(got[k][0], want[k][0], tolerance);
    near(got[k][1], want[k][1], tolerance);
  }
}

const W = 800;
const H = 1000;
const BOX: PixelRect = { x: 300, y: 280, w: 220, h: 132 };

function withMarker(box = BOX, width = W, height = H) {
  const img = room(width, height);
  marker(img, box);
  return img;
}

const maskAt = (mask: Uint8Array | undefined, x: number, y: number) =>
  mask?.[y * W + x];

describe("the marker's colour", () => {
  it("magenta in light and in shade is the marker's colour; pale pink, purple, red and grey are not", () => {
    expect(isMarkerPixel(255, 0, 255)).toBe(true);
    expect(isMarkerPixel(255, 15, 235)).toBe(true);
    expect(isMarkerPixel(153, 9, 141)).toBe(true);
    expect(isMarkerPixel(196, 0, 196)).toBe(true);
    // The matte magenta an image model draws leans toward raspberry (hue
    // about 335 to 340 degrees in the committed generated settings).
    expect(isMarkerPixel(182, 34, 95)).toBe(true);
    expect(isMarkerPixel(179, 31, 81)).toBe(true);
    // Too dark to tell, pale pink, purple, red, orange, grey, the warm wall.
    expect(isMarkerPixel(36, 4, 34)).toBe(false);
    expect(isMarkerPixel(255, 200, 230)).toBe(false);
    expect(isMarkerPixel(235, 190, 225)).toBe(false);
    expect(isMarkerPixel(120, 0, 255)).toBe(false);
    expect(isMarkerPixel(230, 20, 30)).toBe(false);
    expect(isMarkerPixel(184, 100, 63)).toBe(false);
    expect(isMarkerPixel(128, 128, 128)).toBe(false);
    expect(isMarkerPixel(239, 230, 216)).toBe(false);
    expect(isMarkerPixel(90, 70, 50)).toBe(false);
  });
});

describe("findMarker", () => {
  it("a shaded marker with its soft shadow is found: box within 2 px, corners within 3 px, its own pixels in the mask", () => {
    const finding = findMarker(withMarker());
    expect(finding.status).toBe("found");
    expect(finding.others).toBe(0);
    expectBox(finding.found?.box, BOX);
    expectCorners(finding.found?.corners, BOX);
    expect(finding.mask).toHaveLength(W * H);
    expect(maskAt(finding.mask, 410, 346)).toBe(255);
    expect(maskAt(finding.mask, BOX.x + 2, BOX.y + BOX.h - 3)).toBe(255);
    // The shadow beside it and the wall are not the marker.
    expect(maskAt(finding.mask, BOX.x + BOX.w + 5, BOX.y + BOX.h + 5)).toBe(0);
    expect(maskAt(finding.mask, 20, 20)).toBe(0);
    const lit = finding.mask?.reduce(
      (n: number, v: number) => n + (v === 255 ? 1 : 0),
      0,
    );
    expect(lit).toBe(finding.found?.areaPx);
    near(finding.found?.areaPx ?? 0, BOX.w * BOX.h, BOX.w + BOX.h);
  });

  it("a dark bar across the marker leaves it found, its corners the whole marker's, its fill below 0.95 and the bar at 0 in the mask", () => {
    const bar: Rgb = hex("#2b2620");
    // A lever across it, 20 px of its 132 px height.
    const across = withMarker();
    paint(across, { x: 250, y: 330, w: 320, h: 20 }, () => bar);
    // A post down it, 30 px of its 220 px width.
    const down = withMarker();
    paint(down, { x: 400, y: 250, w: 30, h: 200 }, () => bar);
    for (const [img, inBar] of [
      [across, [410, 340]],
      [down, [415, 346]],
    ] as const) {
      const finding = findMarker(img);
      expect(finding.status).toBe("found");
      expectCorners(finding.found?.corners, BOX);
      expectBox(finding.found?.box, BOX);
      expect(finding.found?.fill).toBeLessThan(0.95);
      expect(maskAt(finding.mask, inBar[0], inBar[1])).toBe(0);
      expect(maskAt(finding.mask, BOX.x + 5, BOX.y + 5)).toBe(255);
      expect(maskAt(finding.mask, BOX.x + BOX.w - 6, BOX.y + BOX.h - 6)).toBe(
        255,
      );
    }
  });

  it("an unobstructed marker fills its quad (fill above 0.95)", () => {
    const finding = findMarker(withMarker());
    expect(finding.found?.fill).toBeGreaterThan(0.95);
    expect(finding.found?.fill).toBeLessThanOrEqual(1);
  });

  it("a faint pink reflection under it, a tenth of its area at saturation 0.3 or less, is ignored; specks below the noise floor too", () => {
    const img = withMarker();
    // About a tenth of the marker's area, saturation about 0.19.
    paint(img, { x: BOX.x, y: BOX.y + BOX.h + 22, w: BOX.w, h: 13 }, () => [
      235, 190, 225,
    ]);
    // Specks of the marker's own colour, 5 x 5 px each.
    for (const [x, y] of [
      [40, 60],
      [700, 120],
      [90, 900],
      [650, 860],
      [120, 500],
    ]) {
      paint(img, { x, y, w: 5, h: 5 }, () => [255, 0, 255]);
    }
    const finding = findMarker(img);
    expect(finding.status).toBe("found");
    expect(finding.others).toBe(0);
    expectBox(finding.found?.box, BOX);
  });

  it("a second magenta shape a quarter of the first's area or more makes it ambiguous", () => {
    const img = withMarker();
    // A third of the marker's area, its edges in line with none of the
    // marker's.
    marker(img, { x: 80, y: 700, w: 120, h: 80 });
    const finding = findMarker(img);
    expect(finding.status).toBe("ambiguous");
    expect(finding.others).toBeGreaterThanOrEqual(1);
    expect(finding.found).toBeUndefined();
    expect(finding.mask).toBeUndefined();
  });

  it("two equal markers side by side, a marker's width apart, are ambiguous, not one marker", () => {
    const img = room(900, H);
    marker(img, { x: 150, y: 300, w: 200, h: 120 });
    marker(img, { x: 550, y: 300, w: 200, h: 120 });
    const finding = findMarker(img);
    expect(finding.status).toBe("ambiguous");
    expect(finding.others).toBeGreaterThanOrEqual(1);
    expect(finding.found).toBeUndefined();
  });

  it("no magenta above the noise floor: missing", () => {
    expect(findMarker(room(W, H))).toMatchObject({
      status: "missing",
      others: 0,
    });
    const specks = room(W, H);
    for (const [x, y] of [
      [40, 60],
      [700, 120],
      [400, 500],
    ]) {
      paint(specks, { x, y, w: 6, h: 6 }, () => [255, 0, 255]);
    }
    const finding = findMarker(specks);
    expect(finding).toMatchObject({ status: "missing", others: 0 });
    expect(finding.found).toBeUndefined();
  });

  it("a marker touching the frame's edge: cut-off", () => {
    for (const box of [
      { x: 0, y: 280, w: 220, h: 132 },
      { x: 300, y: 0, w: 220, h: 132 },
      { x: W - 220, y: 280, w: 220, h: 132 },
      { x: 300, y: H - 132, w: 220, h: 132 },
    ]) {
      const finding = findMarker(withMarker(box));
      expect(finding.status).toBe("cut-off");
      expect(finding.found).toBeUndefined();
    }
  });

  it("past its deadline the finder stops with MarkerTimeout", () => {
    const img = withMarker();
    expect(() => findMarker(img, { deadline: 0, now: () => 1 })).toThrow(
      MarkerTimeout,
    );
    let t = 0;
    expect(() => findMarker(img, { deadline: 50, now: () => t++ })).toThrow(
      MarkerTimeout,
    );
    expect(new MarkerTimeout()).toBeInstanceOf(Error);
    // With time to spare it finishes.
    expect(findMarker(img, { deadline: Number.POSITIVE_INFINITY }).status).toBe(
      "found",
    );
  });
});

// The mock's PNG decoded as the take check decodes it.
function decode(png: Uint8Array): RgbaImage {
  const b = Buffer.from(png);
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${b.toString("base64")}"/></svg>`;
  const out = new Resvg(svg).render();
  return { width: out.width, height: out.height, pixels: out.pixels };
}

describe("the mock's setting", () => {
  it("the mock's room holds no magenta but its marker", () => {
    const { png, drawn } = drawMockSetting({
      width: 1024,
      height: 1280,
      marker: { w: 5, h: 3 },
    });
    const img = decode(png);
    // One pixel of give at the marker's edge.
    const inside = (x: number, y: number) =>
      drawn.some(
        (r: { x: number; y: number; w: number; h: number }) =>
          x >= r.x - 1 && x <= r.x + r.w && y >= r.y - 1 && y <= r.y + r.h,
      );
    let stray = 0;
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        if (inside(x, y)) continue;
        const i = 4 * (y * img.width + x);
        if (
          isMarkerPixel(img.pixels[i], img.pixels[i + 1], img.pixels[i + 2])
        ) {
          stray++;
        }
      }
    }
    expect(stray).toBe(0);
    const finding = findMarker(img);
    expect(finding.status).toBe("found");
    expectBox(finding.found?.box, drawn[0]);
  });
});
