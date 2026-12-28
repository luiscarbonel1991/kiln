import { Resvg } from "@resvg/resvg-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findMarker } from "@/domain/marker-pixels";
import { ASPECT_OFF_MAX, markerRefusal, TILT_MAX_DEG } from "@/domain/mount";
import { type MarkerAsk, markerRecord } from "@/domain/scene-marker";
import { drawMockSetting, mockSettingSize } from "@/providers/mock/setting";

// The PNG's pixels, decoded as the take check decodes (resvg, an <image> at
// its own size).
function decode(png: Uint8Array) {
  const b = Buffer.from(png);
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${b.toString("base64")}"/></svg>`;
  const out = new Resvg(svg).render();
  return { width: out.width, height: out.height, pixels: out.pixels };
}
const at = (img: ReturnType<typeof decode>, x: number, y: number) => {
  const i = 4 * (Math.round(y) * img.width + Math.round(x));
  return [img.pixels[i], img.pixels[i + 1], img.pixels[i + 2]];
};
const vivid = ([r, g, b]: number[]) => r > 150 && b > 150 && g < 90;
const anyVivid = (img: ReturnType<typeof decode>) => {
  for (let i = 0; i < img.width * img.height; i++) {
    const r = img.pixels[4 * i];
    const g = img.pixels[4 * i + 1];
    const b = img.pixels[4 * i + 2];
    if (r > 150 && b > 150 && g < 90) return true;
  }
  return false;
};

describe("the mock's setting", () => {
  it("a mock setting is a PNG at the 2K size of its aspect, or the 1K size without 2K", () => {
    expect(mockSettingSize({ aspect: "4:5", size: "2k" })).toEqual({
      width: 1600,
      height: 2000,
    });
    expect(mockSettingSize({ aspect: "1:1", size: "2k" })).toEqual({
      width: 2048,
      height: 2048,
    });
    expect(mockSettingSize({ aspect: "9:16", size: "2k" })).toEqual({
      width: 1152,
      height: 2048,
    });
    expect(mockSettingSize({ aspect: "4:5" })).toEqual({
      width: 1024,
      height: 1280,
    });
    expect(mockSettingSize({ aspect: "4:5", size: "1k" })).toEqual({
      width: 1024,
      height: 1280,
    });
    // No size of its own: the standard ones.
    expect(mockSettingSize({ aspect: "1:1" })).toEqual({
      width: 1024,
      height: 1024,
    });
    expect(mockSettingSize({ aspect: "2:3" })).toEqual({
      width: 1024,
      height: 1536,
    });
    expect(mockSettingSize({ aspect: "21:9", size: "2k" })).toEqual({
      width: 1024,
      height: 1024,
    });

    const { png } = drawMockSetting({
      width: 1024,
      height: 1280,
      marker: { w: 5, h: 3 },
    });
    expect(Buffer.from(png).subarray(1, 4).toString("latin1")).toBe("PNG");
    const img = decode(png);
    expect([img.width, img.height]).toEqual([1024, 1280]);
  });

  it("its marker sits a little above the middle, at the asked marker's proportions", () => {
    const W = 1024;
    const H = 1280;
    const { png, drawn } = drawMockSetting({
      width: W,
      height: H,
      marker: { w: 5, h: 3 },
    });
    expect(drawn).toHaveLength(1);
    const [m] = drawn;
    expect(m.w).toBe(Math.round(0.22 * W));
    expect(m.h).toBe(Math.round((m.w * 3) / 5));
    expect(Math.abs(m.x + m.w / 2 - W / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.y + m.h / 2 - 0.42 * H)).toBeLessThanOrEqual(1);
    for (const v of [m.x, m.y, m.w, m.h])
      expect(Number.isInteger(v)).toBe(true);

    const img = decode(png);
    expect(vivid(at(img, m.x + m.w / 2, m.y + m.h / 2))).toBe(true);
    expect(vivid(at(img, m.x + 3, m.y + 3))).toBe(true);
    expect(vivid(at(img, m.x + m.w - 4, m.y + m.h - 4))).toBe(true);
    // The room around it is not.
    expect(vivid(at(img, 20, 20))).toBe(false);
    expect(vivid(at(img, W / 2, H - 20))).toBe(false);

    // A tall marker is capped at 0.4 of the frame's height.
    const tall = drawMockSetting({
      width: W,
      height: H,
      marker: { w: 1, h: 10 },
    }).drawn[0];
    expect(tall.h).toBe(Math.round(0.4 * H));
  });

  it("KILN_MOCK_MARKER draws no marker, two markers, or one running off the edge", () => {
    const W = 1024;
    const H = 1024;
    const base = { width: W, height: H, marker: { w: 4, h: 4 } };
    const one = drawMockSetting(base).drawn[0];

    const missing = drawMockSetting({ ...base, variant: "missing" });
    expect(missing.drawn).toEqual([]);
    expect(anyVivid(decode(missing.png))).toBe(false);

    const two = drawMockSetting({ ...base, variant: "two" });
    expect(two.drawn).toHaveLength(2);
    expect(two.drawn[0]).toEqual(one);
    const second = two.drawn[1];
    expect(Math.abs(second.x - 0.08 * W)).toBeLessThanOrEqual(1);
    expect(Math.abs(second.y - 0.68 * H)).toBeLessThanOrEqual(1);
    expect(Math.abs(second.w - 0.6 * one.w)).toBeLessThanOrEqual(1);
    expect(Math.abs(second.h - 0.6 * one.h)).toBeLessThanOrEqual(1);
    expect(
      vivid(
        at(decode(two.png), second.x + second.w / 2, second.y + second.h / 2),
      ),
    ).toBe(true);

    const edge = drawMockSetting({ ...base, variant: "edge" });
    expect(edge.drawn).toHaveLength(1);
    expect(edge.drawn[0].x).toBe(W - Math.round(one.w / 2));
    expect(edge.drawn[0].x + edge.drawn[0].w).toBeGreaterThan(W);
    expect(vivid(at(decode(edge.png), W - 2, edge.drawn[0].y + 10))).toBe(true);
  });
});

// Measured on what the mock draws, by the finder a real setting goes through:
// 12 degrees reads as 11.8 to 12.2 and is refused for its angle, 1.4 times as
// wide reads as 1.39 to 1.41 and is refused for its shape, for each of these
// products at each size.
describe("a marker that is found and cannot take the photo", () => {
  const PRODUCTS = [
    { w: 5, h: 3 },
    { w: 4, h: 4 },
    { w: 3, h: 5 },
    { w: 10, h: 2 },
  ];
  const seen = (
    marker: { w: number; h: number },
    aspect: string,
    variant?: "tilted" | "wide",
  ) => {
    const img = decode(
      drawMockSetting({
        ...mockSettingSize({ aspect, size: "2k" }),
        marker,
        variant,
      }).png,
    );
    const asked: MarkerAsk = {
      colour: "#ff00ff",
      colourName: "magenta",
      size: { ...marker, unit: "in" },
      shape: "rounded rectangle plaque",
      view: "front",
      camera: "eye",
      distance: "medium",
      place: "beside a front door",
    };
    return markerRecord(
      asked,
      img,
      findMarker(img),
      "https://storage.test/masks/marker.png",
      "2026-12-27T10:00:00.000Z",
    );
  };

  it("a tilted marker is refused for its angle and a wide one for its shape, by the real finder", {
    timeout: 60_000,
  }, () => {
    for (const marker of PRODUCTS) {
      for (const aspect of ["1:1", "4:5", "9:16"]) {
        const of = `${marker.w} x ${marker.h} at ${aspect}`;
        expect(markerRefusal(seen(marker, aspect)), of).toBeNull();

        const tilted = seen(marker, aspect, "tilted");
        expect(tilted.status, of).toBe("found");
        expect(markerRefusal(tilted), of).toBe("angle");
        const { tl, tr } = tilted.found?.corners ?? { tl: [0, 0], tr: [0, 0] };
        const lean = Math.atan2(tr[1] - tl[1], tr[0] - tl[0]);
        // Past the limit by more than the finder's own error.
        expect(Math.abs((lean * 180) / Math.PI), of).toBeGreaterThan(
          TILT_MAX_DEG + 2,
        );

        const wide = seen(marker, aspect, "wide");
        expect(wide.status, of).toBe("found");
        expect(markerRefusal(wide), of).toBe("shape");
        const { asked, seen: made } = wide.found?.aspect ?? {
          asked: 1,
          seen: 1,
        };
        expect(made / asked - 1, of).toBeGreaterThan(2 * ASPECT_OFF_MAX);
      }
    }
  });
});

describe("KILN_MOCK_MOUNT", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("it is fail or not set; any other value is refused when the environment is read", async () => {
    for (const [value, read] of [
      ["", undefined],
      ["fail", "fail"],
    ] as const) {
      vi.resetModules();
      vi.stubEnv("KILN_MOCK_MOUNT", value);
      expect((await import("../../env")).env.KILN_MOCK_MOUNT).toBe(read);
    }
    vi.resetModules();
    vi.stubEnv("KILN_MOCK_MOUNT", "slow");
    await expect(import("../../env")).rejects.toThrow(/KILN_MOCK_MOUNT/);
  });
});

describe("KILN_MOCK_MARKER", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("an empty KILN_MOCK_MARKER is not set; any other value is refused when the environment is read", async () => {
    vi.resetModules();
    vi.stubEnv("KILN_MOCK_MARKER", "");
    expect((await import("../../env")).env.KILN_MOCK_MARKER).toBeUndefined();

    for (const variant of ["missing", "two", "edge", "tilted", "wide"]) {
      vi.resetModules();
      vi.stubEnv("KILN_MOCK_MARKER", variant);
      expect((await import("../../env")).env.KILN_MOCK_MARKER).toBe(variant);
    }

    vi.resetModules();
    vi.stubEnv("KILN_MOCK_MARKER", "blue");
    await expect(import("../../env")).rejects.toThrow(/KILN_MOCK_MARKER/);
  });
});
