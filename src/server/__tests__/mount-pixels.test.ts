import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { canvasPixels, cutoutBox, productPixels } from "@/server/mount/pixels";
import { greyPng } from "@/server/qc/grey-png";

// The photo and the setting resampled for a mount, through real ImageMagick,
// on images drawn here. A pixel is indexed whole: (y * width + x) * 3 +
// channel for colour, y * width + x for a mask or an alpha.

const hasMagick = (() => {
  try {
    execFileSync("magick", ["-version"]);
    return true;
  } catch {
    return false;
  }
})();

const image = (args: string[], input?: Uint8Array) =>
  new Uint8Array(execFileSync("magick", args, { input, maxBuffer: 256 << 20 }));

// An 8-bit grey mask PNG with each box at its value, 0 elsewhere.
function mask(
  width: number,
  height: number,
  boxes: { x: number; y: number; w: number; h: number; v?: number }[],
): Uint8Array {
  const grey = new Uint8Array(width * height);
  for (const b of boxes) {
    for (let y = b.y; y < b.y + b.h; y++) {
      grey.fill(b.v ?? 255, y * width + b.x, y * width + b.x + b.w);
    }
  }
  return greyPng(grey, width, height);
}

// A blue square in the top left corner of a red photo, 300 wide and 200 tall.
const PHOTO = ["-size", "300x200", "xc:#C82814", "-fill", "#1450C8", "-draw"];

// The same photo as a camera held on its side saves it: the pixels as shot,
// and an EXIF orientation that says "turn me a quarter to the right".
function turnedJpeg(): Uint8Array {
  const jpeg = Buffer.from(
    image([...PHOTO, "rectangle 0,0 99,99", "-quality", "100", "jpeg:-"]),
  );
  const tiff = Buffer.from([
    ...[0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08],
    ...[0x00, 0x01],
    ...[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0, 0],
    ...[0x00, 0x00, 0x00, 0x00],
  ]);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + 2);
  return new Uint8Array(
    Buffer.concat([
      jpeg.subarray(0, 2),
      Buffer.from([0xff, 0xe1]),
      length,
      body,
      jpeg.subarray(2),
    ]),
  );
}

// A photo of fine vertical stripes, 3 px light and 3 px dark: at half its
// size each stripe is about one canvas pixel wide.
const STRIPES = { width: 3000, height: 1800 };
function stripesPng(): Uint8Array {
  const { width, height } = STRIPES;
  const raw = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Math.floor(x / 3) % 2 === 0 ? 220 : 40;
      const i = (y * width + x) * 3;
      raw[i] = v;
      raw[i + 1] = v;
      raw[i + 2] = v;
    }
  }
  return image(
    ["-size", `${width}x${height}`, "-depth", "8", "rgb:-", "png:-"],
    raw,
  );
}

// How sharp the stripes are: the mean step between neighbouring pixels of
// the green channel across the middle of the picture.
function contrast(rgb: Uint8Array, width: number, height: number): number {
  let sum = 0;
  let n = 0;
  for (let y = Math.floor(height * 0.3); y < height * 0.7; y++) {
    for (let x = Math.floor(width * 0.3); x < width * 0.7; x++) {
      const i = (y * width + x) * 3 + 1;
      sum += Math.abs(rgb[i] - rgb[i + 3]);
      n++;
    }
  }
  return sum / n;
}

const signal = () => new AbortController().signal;

describe.skipIf(!hasMagick)("a mount's pixels", { timeout: 60_000 }, () => {
  it("the cut-out's box is its mask's pixels at 128 or over; 127 is out; a mask that touches the photo's edge gives the right box", async () => {
    expect(
      await cutoutBox(
        mask(300, 200, [
          { x: 50, y: 40, w: 100, h: 60, v: 128 },
          { x: 200, y: 100, w: 50, h: 50, v: 127 },
        ]),
      ),
    ).toEqual({ x: 50, y: 40, w: 100, h: 60 });
    expect(
      await cutoutBox(mask(300, 200, [{ x: 0, y: 0, w: 120, h: 200 }])),
    ).toEqual({ x: 0, y: 0, w: 120, h: 200 });
    expect(
      await cutoutBox(mask(300, 200, [{ x: 250, y: 150, w: 50, h: 50 }])),
    ).toEqual({ x: 250, y: 150, w: 50, h: 50 });
    expect(
      await cutoutBox(mask(300, 200, [{ x: 0, y: 0, w: 300, h: 200 }])),
    ).toEqual({ x: 0, y: 0, w: 300, h: 200 });
  });

  it("the cut-out's box stops when the mount's signal ends", async () => {
    const controller = new AbortController();
    const box = cutoutBox(
      mask(300, 200, [{ x: 50, y: 40, w: 100, h: 60 }]),
      controller.signal,
    );
    controller.abort();
    await expect(box).rejects.toThrow();
    const ended = new AbortController();
    ended.abort();
    await expect(
      cutoutBox(mask(300, 200, [{ x: 0, y: 0, w: 10, h: 10 }]), ended.signal),
    ).rejects.toThrow();
  });

  it("a JPEG with EXIF orientation 6 comes out upright, matching a mask made at its upright size", async () => {
    const photo = turnedJpeg();
    // Shown upright the photo is 200 x 300, its blue square top right.
    const whole = mask(200, 300, [{ x: 0, y: 0, w: 200, h: 300 }]);
    const box = await cutoutBox(whole);
    expect(box).toEqual({ x: 0, y: 0, w: 200, h: 300 });
    const out = await productPixels(
      photo,
      whole,
      box,
      { w: 100, h: 150 },
      0,
      signal(),
    );
    expect(out.rgb).toHaveLength(100 * 150 * 3);
    expect(out.alpha).toHaveLength(100 * 150);
    const px = (x: number, y: number) => {
      const i = (y * 100 + x) * 3;
      return [out.rgb[i], out.rgb[i + 1], out.rgb[i + 2]];
    };
    const [r1, , b1] = px(75, 20);
    expect(b1).toBeGreaterThan(r1 + 80);
    const [r2, , b2] = px(25, 20);
    expect(r2).toBeGreaterThan(b2 + 80);
    const [r3, , b3] = px(75, 120);
    expect(r3).toBeGreaterThan(b3 + 80);
    expect(out.alpha[75 * 100 + 50]).toBe(255);

    // The cut-out keeps the blue square, where the upright photo shows it.
    const square = mask(200, 300, [{ x: 100, y: 0, w: 100, h: 100 }]);
    const squareBox = await cutoutBox(square);
    expect(squareBox).toEqual({ x: 100, y: 0, w: 100, h: 100 });
    const kept = await productPixels(
      photo,
      square,
      squareBox,
      { w: 50, h: 50 },
      0,
      signal(),
    );
    const centre = (25 * 50 + 25) * 3;
    expect(kept.rgb[centre + 2]).toBeGreaterThan(kept.rgb[centre] + 80);
    expect(kept.alpha[25 * 50 + 25]).toBe(255);
  });

  it("a one-pixel stripe pattern comes out measurably sharper than the same photo taken through a 1024 px copy", async () => {
    const photo = stripesPng();
    const whole = mask(STRIPES.width, STRIPES.height, [
      { x: 0, y: 0, w: STRIPES.width, h: STRIPES.height },
    ]);
    const size = { w: 1500, h: 900 };
    const out = await productPixels(
      photo,
      whole,
      { x: 0, y: 0, w: STRIPES.width, h: STRIPES.height },
      size,
      0,
      signal(),
    );
    expect(out.rgb).toHaveLength(size.w * size.h * 3);
    const once = contrast(out.rgb, size.w, size.h);
    // What the cut-out model read: the photo at 1024 px, then up to its place.
    const throughCopy = image(
      [
        "-",
        "-filter",
        "Lanczos",
        "-resize",
        "1024x1024!",
        "-resize",
        `${size.w}x${size.h}!`,
        "-depth",
        "8",
        "rgb:-",
      ],
      photo,
    );
    const twice = contrast(throughCopy, size.w, size.h);
    expect(once).toBeGreaterThan(2 * twice);
    expect(once).toBeGreaterThan(60);
  });

  it("the setting is cover-cropped to the canvas, and its marker mask carried with it by nearest neighbour", async () => {
    const setting = image([
      "-size",
      "1024x1536",
      "xc:#ECE3D4",
      "-fill",
      "#E010E0",
      "-draw",
      "rectangle 400,500 599,619",
      "png:-",
    ]);
    const markerMask = mask(1024, 1536, [{ x: 400, y: 500, w: 200, h: 120 }]);
    const canvas = { width: 2000, height: 2500 };
    const out = await canvasPixels(setting, markerMask, canvas, signal());
    expect(out.rgb).toHaveLength(2000 * 2500 * 3);
    expect(out.mask).toHaveLength(2000 * 2500);
    // Nothing but 0 and 255: no blend at the marker's edge.
    const values = new Set<number>(out.mask);
    expect([...values].sort((a, b) => a - b)).toEqual([0, 255]);
    // Scaled by 2000 / 1024; 250 canvas px cut from the top and the bottom.
    const s = 2000 / 1024;
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < 2500; y++) {
      for (let x = 0; x < 2000; x++) {
        if (out.mask[y * 2000 + x] !== 255) continue;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
    expect(Math.abs(x0 - 400 * s)).toBeLessThanOrEqual(2);
    expect(Math.abs(y0 - (500 * s - 250))).toBeLessThanOrEqual(2);
    expect(Math.abs(x1 + 1 - 600 * s)).toBeLessThanOrEqual(2);
    expect(Math.abs(y1 + 1 - (620 * s - 250))).toBeLessThanOrEqual(2);
    // The colour moved with it.
    const at = (x: number, y: number) => {
      const i = (y * 2000 + x) * 3;
      return [out.rgb[i], out.rgb[i + 1], out.rgb[i + 2]];
    };
    const mid = at(Math.round(500 * s), Math.round(560 * s - 250));
    expect(mid[0]).toBeGreaterThan(200);
    expect(mid[1]).toBeLessThan(40);
    const wall = at(100, 100);
    expect(Math.abs(wall[0] - 0xec)).toBeLessThanOrEqual(2);
    expect(Math.abs(wall[2] - 0xd4)).toBeLessThanOrEqual(2);
  });

  it("a tilt is applied in the same single pass (distort SRT), not a second resample", async () => {
    const photo = stripesPng();
    const whole = mask(STRIPES.width, STRIPES.height, [
      { x: 0, y: 0, w: STRIPES.width, h: STRIPES.height },
    ]);
    const size = { w: 1500, h: 900 };
    const out = await productPixels(
      photo,
      whole,
      { x: 0, y: 0, w: STRIPES.width, h: STRIPES.height },
      size,
      3,
      signal(),
    );
    expect(out.alpha).toHaveLength(size.w * size.h);
    expect(out.rgb).toHaveLength(size.w * size.h * 3);
    // The plate's top edge leans by the tilt: the first opaque row of a
    // column moves by tan(3 deg) a column (the median of local slopes).
    const top = (x: number) => {
      for (let y = 0; y < size.h; y++) {
        if (out.alpha[y * size.w + x] >= 128) return y;
      }
      return size.h;
    };
    const slopes: number[] = [];
    for (let x = 0; x + 50 < size.w; x += 10) {
      const a = top(x);
      const b = top(x + 50);
      if (a > 2 && b > 2 && a < size.h / 2 && b < size.h / 2) {
        slopes.push(Math.abs(b - a) / 50);
      }
    }
    expect(slopes.length).toBeGreaterThan(20);
    slopes.sort((a, b) => a - b);
    const median = slopes[Math.floor(slopes.length / 2)];
    expect(Math.abs(median - Math.tan((3 * Math.PI) / 180))).toBeLessThan(
      0.015,
    );
    // Still sharper than the photo taken through a 1024 px copy, untilted.
    const throughCopy = image(
      [
        "-",
        "-filter",
        "Lanczos",
        "-resize",
        "1024x1024!",
        "-resize",
        `${size.w}x${size.h}!`,
        "-depth",
        "8",
        "rgb:-",
      ],
      photo,
    );
    expect(contrast(out.rgb, size.w, size.h)).toBeGreaterThan(
      1.5 * contrast(throughCopy, size.w, size.h),
    );
  });

  it("a call past its signal or time is killed, and the step fails as a failure, not a hang", async () => {
    const photo = stripesPng();
    const whole = mask(STRIPES.width, STRIPES.height, [
      { x: 0, y: 0, w: STRIPES.width, h: STRIPES.height },
    ]);
    const box = { x: 0, y: 0, w: STRIPES.width, h: STRIPES.height };
    const settle = (p: Promise<unknown>) =>
      p.then(
        () => "resolved",
        (error: unknown) => (error instanceof Error ? "failed" : "thrown"),
      );

    const aborted = new AbortController();
    aborted.abort();
    const started = Date.now();
    expect(
      await settle(
        productPixels(
          photo,
          whole,
          box,
          { w: 1500, h: 900 },
          0,
          aborted.signal,
        ),
      ),
    ).toBe("failed");
    expect(
      await settle(
        productPixels(
          photo,
          whole,
          box,
          { w: 1500, h: 900 },
          0,
          AbortSignal.timeout(30),
        ),
      ),
    ).toBe("failed");
    const setting = image(["-size", "1024x1536", "xc:#ECE3D4", "png:-"]);
    expect(
      await settle(
        canvasPixels(
          setting,
          mask(1024, 1536, []),
          { width: 2000, height: 2500 },
          aborted.signal,
        ),
      ),
    ).toBe("failed");
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
