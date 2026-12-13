import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DOOR_TAG } from "@/domain/__tests__/fixtures/door-tag";
import { Product } from "@/domain/product";
import type { PixelRect } from "@/domain/qc-pixels";
import { markerAsk } from "@/domain/scene-marker";
import { SETTING_FIXTURES } from "@/server/__fixtures__/setting-markers";

// The finder runs for real unless a case asks it to throw.
const finder = vi.hoisted(() => ({ throws: false }));
vi.mock("@/domain/marker-pixels", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/domain/marker-pixels")>();
  return {
    ...real,
    findMarker: (...args: Parameters<typeof real.findMarker>) => {
      if (finder.throws) throw new Error("the finder broke");
      return real.findMarker(...args);
    },
  };
});

const { findMarker } = await import("@/domain/marker-pixels");
const { greyPng } = await import("@/server/qc/grey-png");
const { decodeImage, imageSize } = await import("@/server/qc/decode");
const { MARK_TIMEOUT_MS, markSetting } = await import(
  "@/server/setting-marker"
);

const product = Product.parse({
  ...DOOR_TAG,
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
});
const asked = markerAsk(product, { camera: "eye" }, "a hallway wall");

const storeAsset = vi.fn(
  async (_bytes: Uint8Array, _mime: string, prefix: string) =>
    `https://storage.test/${prefix}/mask-1.png`,
);

beforeEach(() => {
  storeAsset.mockClear();
  storeAsset.mockImplementation(
    async (_bytes: Uint8Array, _mime: string, prefix: string) =>
      `https://storage.test/${prefix}/mask-1.png`,
  );
  finder.throws = false;
});

// A warm room with one shaded matte magenta marker and its soft brown
// shadow, drawn by resvg: the marker's sides on whole pixels.
function marker(width: number, height: number, ratio = 3 / 5): PixelRect {
  const w = Math.round(width * 0.22);
  const h = Math.round(w * ratio);
  return {
    x: Math.round((width - w) / 2),
    y: Math.round(height * 0.42 - h / 2),
    w,
    h,
  };
}

function settingSvg(
  width: number,
  height: number,
  markers: PixelRect[],
): string {
  const shadow = (m: PixelRect) =>
    `<rect x="${m.x + Math.round(width * 0.012)}" y="${m.y + Math.round(height * 0.015)}" width="${m.w}" height="${m.h}" fill="#5a4632" opacity="0.35" filter="url(#soft)"/>`;
  const face = (m: PixelRect) =>
    `<rect x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}" fill="url(#shade)"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#efe6d8"/><stop offset="1" stop-color="#e2d6c3"/></linearGradient><linearGradient id="shade" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="#ff1aff"/><stop offset="1" stop-color="#9c009c"/></linearGradient><filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${width * 0.01}"/></filter></defs><rect width="${width}" height="${height}" fill="url(#wall)"/><rect y="${Math.round(height * 0.78)}" width="${width}" height="${height - Math.round(height * 0.78)}" fill="#b9a183"/><rect x="${Math.round(width * 0.06)}" y="${Math.round(height * 0.1)}" width="${Math.round(width * 0.2)}" height="${Math.round(height * 0.68)}" fill="none" stroke="#cdbfa8" stroke-width="${Math.max(2, Math.round(width * 0.008))}"/><ellipse cx="${Math.round(width * 0.82)}" cy="${Math.round(height * 0.74)}" rx="${Math.round(width * 0.06)}" ry="${Math.round(height * 0.07)}" fill="#b8643f"/>${markers.map(shadow).join("")}${markers.map(face).join("")}</svg>`;
}

const png = (width: number, height: number, markers: PixelRect[]) =>
  new Uint8Array(
    new Resvg(settingSvg(width, height, markers)).render().asPng(),
  );
const jpeg = (bytes: Uint8Array) =>
  new Uint8Array(
    execFileSync("magick", ["png:-", "-quality", "90", "jpeg:-"], {
      input: bytes,
      maxBuffer: 64 << 20,
    }),
  );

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
  const r = box.x + box.w - 1;
  const b = box.y + box.h - 1;
  const want = {
    tl: [box.x, box.y],
    tr: [r, box.y],
    br: [r, b],
    bl: [box.x, b],
  };
  for (const k of ["tl", "tr", "br", "bl"] as const) {
    near(got[k][0], want[k][0], tolerance);
    near(got[k][1], want[k][1], tolerance);
  }
}

const isGreyPng = (bytes: Uint8Array) =>
  bytes[0] === 0x89 && bytes[24] === 8 && bytes[25] === 0;

describe("the mask as a grey PNG", () => {
  it("a grey PNG is 8-bit greyscale at the asked size and reads back pixel for pixel", () => {
    const width = 7;
    const height = 5;
    const grey = new Uint8Array(width * height);
    for (let i = 0; i < grey.length; i++) grey[i] = (i * 37) % 256;
    grey[0] = 0;
    grey[1] = 255;
    const bytes = greyPng(grey, width, height);
    expect(isGreyPng(bytes)).toBe(true);
    expect(imageSize(bytes)).toEqual({ width, height });
    const back = decodeImage(bytes, "image/png");
    expect(back?.width).toBe(width);
    expect(back?.height).toBe(height);
    for (let i = 0; i < grey.length; i++) {
      expect(back?.pixels[4 * i]).toBe(grey[i]);
      expect(back?.pixels[4 * i + 1]).toBe(grey[i]);
      expect(back?.pixels[4 * i + 2]).toBe(grey[i]);
    }
  });
});

describe("markSetting", () => {
  it("a warm room with a shaded marker is found in a PNG and a JPEG, at 1024 and 2048 px, measured in the setting's own pixels", async () => {
    for (const side of [1024, 2048]) {
      const box = marker(side, side);
      const drawn = png(side, side, [box]);
      for (const [bytes, mime] of [
        [drawn, "image/png"],
        [jpeg(drawn), "image/jpeg"],
      ] as const) {
        const record = await markSetting(
          asked,
          { bytes, mime },
          { storeAsset },
        );
        expect(record.status, `${side} ${mime}`).toBe("found");
        expect(record.scene).toEqual({ width: side, height: side });
        expect(record.asked).toEqual(asked);
        expectBox(record.found?.box, box);
        expectCorners(record.found?.corners, box);
        const ppu = record.found?.pxPerUnit ?? 0;
        expect(Math.abs(ppu - box.w / 5) / (box.w / 5)).toBeLessThanOrEqual(
          0.02,
        );
      }
    }
  });

  it("the marker is found in the spike's wall scene and desk scene, within 2 px of the box measured by hand", async () => {
    for (const fixture of Object.values(SETTING_FIXTURES)) {
      const bytes = new Uint8Array(
        readFileSync(
          join(process.cwd(), "src/server/__fixtures__", fixture.file),
        ),
      );
      const record = await markSetting(
        asked,
        { bytes, mime: "image/png" },
        { storeAsset },
      );
      expect(record.status, fixture.file).toBe("found");
      expect(record.scene).toEqual({
        width: fixture.width,
        height: fixture.height,
      });
      expectBox(record.found?.box, fixture.box);
    }
  });

  it("a decode smaller than the setting is scaled back: box, corners and mask at the setting's size", async () => {
    const side = 2048;
    const box = marker(side, side);
    const bytes = png(side, side, [box]);
    const record = await markSetting(
      asked,
      { bytes, mime: "image/png" },
      { storeAsset, maxSide: 1024 },
    );
    expect(record.status).toBe("found");
    expect(record.scene).toEqual({ width: side, height: side });
    // Measured at half size, so a pixel there is two here.
    expectBox(record.found?.box, box, 4);
    expectCorners(record.found?.corners, box, 6);
    near(record.found?.areaPx ?? 0, box.w * box.h, 4 * (box.w + box.h));
    const mask = storeAsset.mock.calls[0][0];
    expect(imageSize(mask)).toEqual({ width: side, height: side });
  });

  it("the mask is stored once, under masks/, and its address is in the record; a store that fails three times lands it unchecked", async () => {
    const box = marker(1024, 1024);
    const bytes = png(1024, 1024, [box]);
    const record = await markSetting(
      asked,
      { bytes, mime: "image/png" },
      { storeAsset },
    );
    expect(storeAsset).toHaveBeenCalledTimes(1);
    const [mask, mime, prefix] = storeAsset.mock.calls[0];
    expect(mime).toBe("image/png");
    expect(prefix).toBe("masks");
    expect(isGreyPng(mask)).toBe(true);
    expect(imageSize(mask)).toEqual({ width: 1024, height: 1024 });
    expect(record.found?.maskUrl).toBe("https://storage.test/masks/mask-1.png");
    // Its marker pixels are 255, the room 0.
    const decoded = decodeImage(mask, "image/png");
    const at = (x: number, y: number) =>
      decoded?.pixels[4 * (Math.floor(y) * 1024 + Math.floor(x))] ?? -1;
    expect(at(box.x + box.w / 2, box.y + box.h / 2)).toBe(255);
    expect(at(10, 10)).toBe(0);

    // Two failures, then it stores.
    storeAsset.mockClear();
    storeAsset
      .mockRejectedValueOnce(new Error("storage down"))
      .mockRejectedValueOnce(new Error("storage down"));
    const second = await markSetting(
      asked,
      { bytes, mime: "image/png" },
      { storeAsset },
    );
    expect(storeAsset).toHaveBeenCalledTimes(3);
    expect(second.status).toBe("found");

    // Three failures: unchecked, never thrown.
    storeAsset.mockClear();
    storeAsset.mockRejectedValue(new Error("storage down"));
    const third = await markSetting(
      asked,
      { bytes, mime: "image/png" },
      { storeAsset },
    );
    expect(storeAsset).toHaveBeenCalledTimes(3);
    expect(third).toMatchObject({ status: "unchecked", why: "error" });
    expect(third.found).toBeUndefined();
  });

  it("a format Kiln cannot open, a finder that throws and one past its time limit land the setting unchecked with why", async () => {
    const bytes = png(1024, 1024, [marker(1024, 1024)]);

    const webp = await markSetting(
      asked,
      { bytes, mime: "image/webp" },
      { storeAsset },
    );
    expect(webp).toMatchObject({ status: "unchecked", why: "decode" });

    const garbage = await markSetting(
      asked,
      { bytes: new Uint8Array([1, 2, 3, 4]), mime: "image/png" },
      { storeAsset },
    );
    expect(garbage).toMatchObject({
      status: "unchecked",
      why: "decode",
      scene: { width: 0, height: 0 },
      asked,
    });

    finder.throws = true;
    const broken = await markSetting(
      asked,
      { bytes, mime: "image/png" },
      { storeAsset },
    );
    expect(broken).toMatchObject({
      status: "unchecked",
      why: "error",
      scene: { width: 1024, height: 1024 },
    });
    finder.throws = false;

    // A clock that runs a second per look: the deadline passes mid-pass.
    let t = 0;
    const late = await markSetting(
      asked,
      { bytes, mime: "image/png" },
      { storeAsset, now: () => (t += 1000), timeoutMs: 5000 },
    );
    expect(late).toMatchObject({ status: "unchecked", why: "timeout" });
    expect(storeAsset).not.toHaveBeenCalled();
  });

  it("missing, ambiguous and cut-off store no mask", async () => {
    const side = 1024;
    const box = marker(side, side);
    const cases: [PixelRect[], string][] = [
      [[], "missing"],
      [[box, { x: 80, y: 700, w: 140, h: 84 }], "ambiguous"],
      [[{ ...box, x: side - Math.round(box.w / 2) }], "cut-off"],
    ];
    for (const [markers, status] of cases) {
      const record = await markSetting(
        asked,
        { bytes: png(side, side, markers), mime: "image/png" },
        { storeAsset },
      );
      expect(record.status).toBe(status);
      expect(record.found).toBeUndefined();
      expect(record.scene).toEqual({ width: side, height: side });
    }
    expect(storeAsset).not.toHaveBeenCalled();
  });

  it("a 2048 x 2048 setting is measured well inside the time limit", async () => {
    const side = 2048;
    const bytes = png(side, side, [marker(side, side)]);
    const started = performance.now();
    const record = await markSetting(
      asked,
      { bytes, mime: "image/png" },
      { storeAsset },
    );
    const took = performance.now() - started;
    expect(record.status).toBe("found");
    expect(took).toBeLessThan(MARK_TIMEOUT_MS / 4);

    if (process.env.KILN_MEASURE === "1") {
      const runs = 10;
      const times = { decode: [], find: [], encode: [], total: [] } as Record<
        "decode" | "find" | "encode" | "total",
        number[]
      >;
      const rssBefore = process.memoryUsage().rss;
      let rssPeak = rssBefore;
      for (let i = 0; i <= runs; i++) {
        const t0 = performance.now();
        const img = decodeImage(bytes, "image/png", 4096);
        const t1 = performance.now();
        const finding = img ? findMarker(img) : null;
        const t2 = performance.now();
        if (finding?.mask) greyPng(finding.mask, side, side);
        const t3 = performance.now();
        await markSetting(asked, { bytes, mime: "image/png" }, { storeAsset });
        const t4 = performance.now();
        rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
        if (i === 0) continue;
        times.decode.push(t1 - t0);
        times.find.push(t2 - t1);
        times.encode.push(t3 - t2);
        times.total.push(t4 - t3);
      }
      const median = (xs: number[]) =>
        [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
      for (const [part, xs] of Object.entries(times)) {
        console.log(
          `${part}: median ${median(xs).toFixed(1)} ms, max ${Math.max(...xs).toFixed(1)} ms`,
        );
      }
      console.log(
        `rss growth: ${((rssPeak - rssBefore) / 2 ** 20).toFixed(1)} MB; node ${process.version}`,
      );
    }
    // The measuring loop marks eleven times; the normal run asserts its own bound.
  }, 30_000);
});
