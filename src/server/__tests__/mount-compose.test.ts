import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { rasterType } from "@/domain/image-type";
import { findMarker, isMarkerPixel } from "@/domain/marker-pixels";
import { FIRST_CHOICES } from "@/domain/mount";
import { lightGain } from "@/domain/mount-pixels";
import { markerRecord } from "@/domain/scene-marker";
import { drawMockSetting, mockSettingSize } from "@/providers/mock/setting";
import {
  askedOf,
  markedSetting,
  platePhoto,
  settingBytes,
} from "@/server/__tests__/fixtures/mount-project";
import { fakeSegmenter } from "@/server/cutout/fake";
import { maskPng } from "@/server/cutout/photo";
import { PHOTO_BYTES } from "@/server/cutout/segmenter";
import { targetSize } from "@/server/deliver/frames";
import { composeOnSetting, MOUNT_DEADLINE_MS } from "@/server/mount/compose";
import { canvasPixels } from "@/server/mount/pixels";
import { rgbPng } from "@/server/mount/rgb-png";
import { decodeImage } from "@/server/qc/decode";
import { greyPng } from "@/server/qc/grey-png";

// A mount composed end to end: the committed settings (real model output)
// and a plate photo drawn here, through real ImageMagick. Nothing is fetched
// and nothing is paid.

const hasMagick = (() => {
  try {
    execFileSync("magick", ["-version"]);
    return true;
  } catch {
    return false;
  }
})();

const ETSY = {
  formats: [
    { key: "square", label: "Square", aspect: "1:1", minPx: 2000 },
    { key: "portrait", label: "Portrait", aspect: "4:5", minPx: 2000 },
  ],
};
const CANVAS = targetSize("4:5", ETSY);

const rgbOf = (bytes: Uint8Array) =>
  new Uint8Array(
    execFileSync("magick", ["-", "-depth", "8", "rgb:-"], {
      input: bytes,
      maxBuffer: 256 << 20,
    }),
  );

const pngSize = (png: Uint8Array) => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

// The CPU time a run takes, in ms: this process's and its ImageMagick
// children's. Unlike the time on the clock, it does not grow while other
// processes hold the cores. Node reports only its own, so each child runs under
// a shell that writes down what the child used (`times`, its second line), on
// one thread: ImageMagick's OpenMP builds (Debian's) spin while a thread waits
// for a core, which would count the wait as work.
async function cpuMs(
  run: () => Promise<unknown>,
): Promise<{ own: number; children: number }> {
  const dir = mkdtempSync(join(tmpdir(), "kiln-mount-cpu-"));
  try {
    const magick = execFileSync("sh", ["-c", "command -v magick"])
      .toString()
      .trim();
    writeFileSync(
      join(dir, "magick"),
      `#!/bin/sh
export OMP_NUM_THREADS=1
"${magick}" "$@"
code=$?
export LC_ALL=C
times > "${dir}/$$.times"
exit $code
`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
    const before = process.cpuUsage();
    await run();
    const { user, system } = process.cpuUsage(before);
    let children = 0;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".times")) continue;
      const line = readFileSync(join(dir, file), "utf8").split("\n")[1];
      const used = /^(\d+)m([\d.]+)s (\d+)m([\d.]+)s$/.exec(line.trim());
      if (!used) throw new Error(`the shell's times do not read: ${line}`);
      const [userMin, userSec, sysMin, sysSec] = used.slice(1).map(Number);
      children += ((userMin + sysMin) * 60 + userSec + sysSec) * 1000;
    }
    return { own: (user + system) / 1000, children };
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}

// The wall card asked 5 x 3 in; a 2200 x 1400 photo of a 5 x 3 plate.
const PLATE = { x: 100, y: 100, w: 2000, h: 1200 };
const wall = () =>
  markedSetting(
    settingBytes("wall"),
    askedOf(5, 3),
    "https://stub.local/masks/wall.png",
  );
const plate = () => platePhoto({ width: 2200, height: 1400, plate: PLATE });

describe.skipIf(!hasMagick)("a mount, end to end", { timeout: 60_000 }, () => {
  it("the composite is a PNG of the frame's delivery size (Etsy 4:5: 2000 x 2500)", async () => {
    expect(CANVAS).toEqual({ width: 2000, height: 2500 });
    const { marker, maskPng: markerMask } = wall();
    const { photo, mask } = plate();
    const out = await composeOnSetting({
      setting: settingBytes("wall"),
      markerMask,
      photo,
      cutoutMask: mask,
      marker,
      canvas: CANVAS,
      choices: FIRST_CHOICES,
    });
    expect(rasterType(out.png)).toBe("image/png");
    expect(pngSize(out.png)).toEqual(CANVAS);
    expect(out.shadow.opacity).toBeGreaterThan(0);
    expect(out.shadow.opacity).toBeLessThanOrEqual(0.35);
    expect(out.shadow.radiusPx).toBeGreaterThan(0);
  });

  it("with the photo's light, inside the product (alpha 255, away from the shadow) the composite equals one resample of the photo within a mean of 2/255", async () => {
    const { marker, maskPng: markerMask } = wall();
    const { photo, mask } = plate();
    const out = await composeOnSetting({
      setting: settingBytes("wall"),
      markerMask,
      photo,
      cutoutMask: mask,
      marker,
      canvas: CANVAS,
      choices: { ...FIRST_CHOICES, light: "photo" },
    });
    expect(out.gain).toEqual([1, 1, 1]);
    const w = Math.round(out.placement.productPx.w);
    const h = Math.round(out.placement.productPx.h);
    // The photo's plate, resampled once to its place.
    const once = new Uint8Array(
      execFileSync(
        "magick",
        [
          "-",
          "-crop",
          `${PLATE.w}x${PLATE.h}+${PLATE.x}+${PLATE.y}`,
          "+repage",
          "-filter",
          "Lanczos",
          "-resize",
          `${w}x${h}!`,
          "-depth",
          "8",
          "rgb:-",
        ],
        { input: photo, maxBuffer: 256 << 20 },
      ),
    );
    const composite = rgbOf(out.png);
    const left = Math.round(out.placement.centre[0] - w / 2);
    const top = Math.round(out.placement.centre[1] - h / 2);
    const inset = 8;
    let sum = 0;
    let n = 0;
    for (let y = inset; y < h - inset; y++) {
      for (let x = inset; x < w - inset; x++) {
        const c = ((top + y) * CANVAS.width + (left + x)) * 3;
        const r = (y * w + x) * 3;
        for (const k of [0, 1, 2])
          sum += Math.abs(composite[c + k] - once[r + k]);
        n += 3;
      }
    }
    expect(n).toBeGreaterThan(10_000);
    expect(sum / n).toBeLessThanOrEqual(2);
  });

  it("the committed wall setting with a 5 x 3 product drawn in the test mounts at its real width with no marker-coloured pixel left and no magenta-shows", async () => {
    const { marker, maskPng: markerMask } = wall();
    expect(marker.status).toBe("found");
    const { photo, mask } = plate();
    const out = await composeOnSetting({
      setting: settingBytes("wall"),
      markerMask,
      photo,
      cutoutMask: mask,
      marker,
      canvas: CANVAS,
      choices: FIRST_CHOICES,
    });
    const s = 2000 / 1024;
    const pxPerUnit = marker.found?.pxPerUnit ?? 0;
    expect(
      Math.abs(out.placement.productPx.w - 5 * pxPerUnit * s * 1.03),
    ).toBeLessThanOrEqual(1);
    // 5.7 px of marker a side at the setting's size, filled from the wall.
    expect(out.residual.filledPx).toBeGreaterThan(0);
    expect(out.residual.magentaPx).toBe(0);
    expect(out.warnings).not.toContain("magenta-shows");
    // The wall's marker is 0.229 of a 1K setting's width.
    expect(out.warnings).toContain("small-at-1k");
    expect(out.warnings).not.toContain("soft-photo");
    expect(out.warnings).not.toContain("cutout-shape");
    const composite = rgbOf(out.png);
    let magenta = 0;
    for (let i = 0; i < CANVAS.width * CANVAS.height; i++) {
      if (
        isMarkerPixel(
          composite[i * 3],
          composite[i * 3 + 1],
          composite[i * 3 + 2],
        )
      ) {
        magenta++;
      }
    }
    expect(magenta).toBe(0);
  });

  // A 1600 x 2000 wall with a 160 x 96 marker, its rim fading over 4 px, and,
  // when asked, its reflection fading over 80 px below it.
  const softWall = (reflection = 0) => {
    const [w, h] = [1600, 2000];
    const rgb = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const out = Math.max(720 - x, x - 879, 950 - y, y - 1045, 0);
        const below = x >= 720 && x <= 879 && y > 1045 ? y - 1045 : 80;
        const t = Math.max(
          0,
          1 - out / 5,
          reflection * (1 - Math.min(80, below) / 80),
        );
        const at = (y * w + x) * 3;
        for (const [k, [m, s]] of [
          [168, 196],
          [22, 190],
          [68, 182],
        ].entries()) {
          rgb[at + k] = Math.round(m * t + s * (1 - t));
        }
      }
    }
    return rgbPng(rgb, w, h);
  };
  const onSoftWall = async (dx: number, reflection = 0) => {
    const setting = await softWall(reflection);
    const { marker, maskPng: markerMask } = markedSetting(
      setting,
      askedOf(5, 3),
      "https://stub.local/masks/soft.png",
    );
    const { photo, mask } = plate();
    return composeOnSetting({
      setting,
      markerMask,
      photo,
      cutoutMask: mask,
      marker,
      canvas: CANVAS,
      choices: { ...FIRST_CHOICES, nudge: { dx, dy: 0, size: 0 } },
    });
  };

  const tintedIn = (png: Uint8Array) => {
    const rgb = rgbOf(png);
    let tinted = 0;
    for (let i = 0; i < CANVAS.width * CANVAS.height; i++) {
      const [r, g, b] = [rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]];
      if (b - g > 4 && r - g > 10) tinted++;
    }
    return tinted;
  };

  it("a marker whose rim fades into the wall leaves no tint around the product", async () => {
    const out = await onSoftWall(0);
    expect(out.residual.magentaPx).toBe(0);
    expect(out.warnings).not.toContain("magenta-shows");
    expect(tintedIn(out.png)).toBe(0);
  });

  it("the marker's reflection does not stay under the product", async () => {
    const out = await onSoftWall(0, 0.15);
    const rgb = rgbOf(out.png);
    const { centre, productPx } = out.placement;
    const x = Math.round(centre[0]);
    const foot = Math.round(centre[1] + productPx.h / 2);
    for (const below of [4, 12, 30, 60]) {
      const i = 3 * ((foot + below) * CANVAS.width + x);
      const pink = (rgb[i] + rgb[i + 2]) / 2 - rgb[i + 1];
      expect(pink, `${below} px below`).toBeLessThan(2);
    }
  });

  it("a thin strip of marker along one side is said, though it is a sliver of the picture", async () => {
    const out = await onSoftWall(0.09);
    expect(out.residual.magentaPx).toBeGreaterThan(500);
    expect(out.residual.magentaPx).toBeLessThan(
      0.0005 * CANVAS.width * CANVAS.height,
    );
    expect(out.warnings).toContain("magenta-shows");
  });

  it("the committed wall and desk settings each give a light gain of 1 +/- 0.02 per channel", async () => {
    const { marker, maskPng: markerMask } = wall();
    const { photo, mask } = plate();
    const out = await composeOnSetting({
      setting: settingBytes("wall"),
      markerMask,
      photo,
      cutoutMask: mask,
      marker,
      canvas: CANVAS,
      choices: FIRST_CHOICES,
    });
    for (const g of out.gain) expect(Math.abs(g - 1)).toBeLessThanOrEqual(0.02);

    for (const [which, asked] of [
      ["wall", askedOf(5, 3)],
      ["desk", askedOf(8, 2)],
    ] as const) {
      const bytes = settingBytes(which);
      const marked = markedSetting(
        bytes,
        asked,
        `https://stub.local/masks/${which}.png`,
      );
      const canvas = await canvasPixels(
        bytes,
        marked.maskPng,
        CANVAS,
        new AbortController().signal,
      );
      const gain = lightGain(
        {
          width: CANVAS.width,
          height: CANVAS.height,
          rgb: canvas.rgb,
        },
        canvas.mask,
      );
      for (const g of gain) expect(Math.abs(g - 1)).toBeLessThanOrEqual(0.02);
    }
  });

  it("the mock's setting (drawMockSetting) and the stand-in segmenter's mask mount through the same code", async () => {
    const size = mockSettingSize({ aspect: "4:5", size: "2k" });
    const { png } = drawMockSetting({ ...size, marker: { w: 5, h: 3 } });
    const img = decodeImage(png, "image/png", 8192);
    if (!img) throw new Error("the mock's setting does not decode");
    const finding = findMarker(img);
    expect(finding.status).toBe("found");
    if (!finding.mask) throw new Error("no mask");
    const marker = markerRecord(
      askedOf(5, 3),
      { width: img.width, height: img.height },
      finding,
      "https://stub.local/masks/mock.png",
      "2026-12-13T09:00:00.000Z",
    );
    const { photo } = platePhoto({
      width: 1200,
      height: 1200,
      plate: { x: 100, y: 300, w: 1000, h: 600 },
    });
    // The stand-in's ellipse, at the photo's size, as a cut-out stores it.
    const ellipse = await fakeSegmenter.segment(new Uint8Array(PHOTO_BYTES));
    const out = await composeOnSetting({
      setting: png,
      markerMask: greyPng(finding.mask, img.width, img.height),
      photo,
      cutoutMask: await maskPng(ellipse, 1200, 1200),
      marker,
      canvas: CANVAS,
      choices: FIRST_CHOICES,
    });
    expect(pngSize(out.png)).toEqual(CANVAS);
    // An ellipse is not the shape of a 5 x 3 plate.
    expect(out.warnings).toContain("cutout-shape");
  });

  it("a pass past 20 s ends as a failure, nothing returned", async () => {
    expect(MOUNT_DEADLINE_MS).toBe(20_000);
    const { marker, maskPng: markerMask } = wall();
    const { photo, mask } = plate();
    const input = {
      setting: settingBytes("wall"),
      markerMask,
      photo,
      cutoutMask: mask,
      marker,
      canvas: CANVAS,
      choices: FIRST_CHOICES,
    };
    const settle = (p: Promise<unknown>) =>
      p.then(
        () => "returned",
        (error: unknown) => (error instanceof Error ? "failed" : "thrown"),
      );
    expect(await settle(composeOnSetting(input, { deadlineMs: 0 }))).toBe(
      "failed",
    );
    let t = 0;
    expect(
      await settle(composeOnSetting(input, { now: () => (t += 30_000) })),
    ).toBe("failed");
  });

  it("an RGB PNG reads back pixel for pixel", async () => {
    const width = 64;
    const height = 48;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 37 + (i >> 5)) % 256;
    const png = await rgbPng(rgb, width, height);
    expect(png[25]).toBe(2);
    expect(png[24]).toBe(8);
    const img = decodeImage(png, "image/png");
    if (!img) throw new Error("the PNG does not decode");
    expect({ width: img.width, height: img.height }).toEqual({ width, height });
    for (let i = 0; i < width * height; i++) {
      expect([
        img.pixels[i * 4],
        img.pixels[i * 4 + 1],
        img.pixels[i * 4 + 2],
        img.pixels[i * 4 + 3],
      ]).toEqual([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255]);
    }
  });

  it("a mount of a 4000 x 3000 photo is well inside the deadline", async () => {
    const { marker, maskPng: markerMask } = wall();
    const { photo, mask } = platePhoto({
      width: 4000,
      height: 3000,
      plate: { x: 500, y: 600, w: 3000, h: 1800 },
    });
    const input = {
      setting: settingBytes("wall"),
      markerMask,
      photo,
      cutoutMask: mask,
      marker,
      canvas: CANVAS,
      choices: FIRST_CHOICES,
    };
    // In CPU time, all of it, as if nothing ran at once: on a free machine the
    // mount takes no longer than this. The compose's own deadline still holds.
    const cpu = await cpuMs(() => composeOnSetting(input));
    expect(cpu.children).toBeGreaterThan(0);
    expect(cpu.own + cpu.children).toBeLessThan(MOUNT_DEADLINE_MS / 2);

    // The Spike's figures again, by hand: KILN_MEASURE=1 pnpm vitest run
    // src/server/__tests__/mount-compose.test.ts
    if (process.env.KILN_MEASURE === "1") {
      const times: number[] = [];
      const rss0 = process.memoryUsage().rss;
      let peak = rss0;
      const loop = monitorEventLoopDelay({ resolution: 10 });
      loop.enable();
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now();
        await composeOnSetting(input);
        times.push(performance.now() - t0);
        peak = Math.max(peak, process.memoryUsage().rss);
      }
      loop.disable();
      times.sort((a, b) => a - b);
      console.log(
        `mount 4000 px: median ${times[5].toFixed(0)} ms, max ${times[9].toFixed(0)} ms, rss +${((peak - rss0) / 2 ** 20).toFixed(0)} MB, loop blocked max ${(loop.max / 1e6).toFixed(0)} ms`,
      );
    }
  });
});
