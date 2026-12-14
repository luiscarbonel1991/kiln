import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { type RasterType, rasterType } from "@/domain/image-type";
import type { PixelRect } from "@/domain/qc-pixels";

// A mount's resampling, through ImageMagick children: the photo cropped to its
// cut-out, turned upright and resized once, straight from its full
// resolution to its place on the canvas; the setting cover-cropped to the
// canvas, its marker's mask carried with it pixel for pixel. The compose
// itself runs in the server's process.

const execFileP = promisify(execFile);

// One run may take this long (the cut-out's limit). Past it, or when the
// mount's signal ends it, the child is killed; `-limit time` makes a child
// whose server died stop on its own.
const MAGICK_TIMEOUT_S = 30;

const DECODER: Record<RasterType, string> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
};

async function magick(args: string[], signal?: AbortSignal): Promise<Buffer> {
  const { stdout } = await execFileP(
    "magick",
    ["-limit", "time", String(MAGICK_TIMEOUT_S), ...args],
    {
      encoding: "buffer",
      maxBuffer: 512 << 20,
      timeout: MAGICK_TIMEOUT_S * 1000,
      killSignal: "SIGKILL",
      signal,
    },
  );
  return stdout;
}

async function withFile<T>(
  bytes: Uint8Array,
  run: (src: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "kiln-mount-"));
  try {
    const src = join(dir, "in");
    await writeFile(src, bytes);
    return await run(src);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function source(bytes: Uint8Array, file: string): string {
  const type = rasterType(bytes);
  if (!type) throw new Error("the image is not a PNG, JPEG or WebP");
  return `${DECODER[type]}:${file}`;
}

// The cut-out's box: its mask's pixels at 128 or over, in the photo's upright
// pixels. A black border first, so a mask that touches the photo's edge still
// trims against black. The mount's signal kills the child.
export async function cutoutBox(
  mask: Uint8Array,
  signal?: AbortSignal,
): Promise<PixelRect> {
  signal?.throwIfAborted();
  return withFile(mask, async (file) => {
    const out = (
      await magick(
        [
          source(mask, file),
          "-colorspace",
          "Gray",
          "-threshold",
          "50%",
          "-bordercolor",
          "black",
          "-border",
          "1",
          "-format",
          "%@ %[fx:maxima.r]",
          "info:",
        ],
        signal,
      )
    )
      .toString()
      .trim();
    const m = /^(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s+(\S+)$/.exec(out);
    if (!m || Number(m[5]) === 0)
      throw new Error("the cut-out's mask is empty");
    return {
      x: Number(m[3]) - 1,
      y: Number(m[4]) - 1,
      w: Number(m[1]),
      h: Number(m[2]),
    };
  });
}

// The geometry of one pass: untilted, a crop and a Lanczos resize; tilted, the
// same box scaled and turned about its centre in one distort, the area outside
// the photo transparent.
function geometry(
  box: PixelRect,
  size: { w: number; h: number },
  tiltDeg: number,
): string[] {
  if (tiltDeg === 0) {
    return [
      "-crop",
      `${box.w}x${box.h}+${box.x}+${box.y}`,
      "+repage",
      "-filter",
      "Lanczos",
      "-resize",
      `${size.w}x${size.h}!`,
    ];
  }
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return [
    "-filter",
    "Lanczos",
    "-define",
    `distort:viewport=${size.w}x${size.h}+0+0`,
    "-distort",
    "SRT",
    `${cx},${cy} ${size.w / box.w},${size.h / box.h} ${tiltDeg} ${size.w / 2},${size.h / 2}`,
    "+repage",
  ];
}

// The product's pixels at their size on the canvas: the photo's colour (its
// own transparency on white) and the cut-out's mask as the alpha, each
// resampled once from full resolution, in two children at once.
export async function productPixels(
  photo: Uint8Array,
  mask: Uint8Array,
  box: PixelRect,
  size: { w: number; h: number },
  tiltDeg: number,
  signal: AbortSignal,
): Promise<{ rgb: Uint8Array; alpha: Uint8Array }> {
  signal.throwIfAborted();
  const pass = geometry(box, size, tiltDeg);
  const [rgb, alpha] = await Promise.all([
    withFile(photo, (file) =>
      magick(
        [
          source(photo, file),
          "-auto-orient",
          "-background",
          "white",
          "-alpha",
          "remove",
          "-alpha",
          "off",
          "-virtual-pixel",
          "edge",
          ...pass,
          "-depth",
          "8",
          "rgb:-",
        ],
        signal,
      ),
    ),
    withFile(mask, (file) =>
      magick(
        [
          source(mask, file),
          "-colorspace",
          "Gray",
          "-alpha",
          "off",
          "-virtual-pixel",
          "black",
          ...pass,
          "-depth",
          "8",
          "gray:-",
        ],
        signal,
      ),
    ),
  ]);
  if (rgb.length !== size.w * size.h * 3 || alpha.length !== size.w * size.h) {
    throw new Error("the product's pixels came back at another size");
  }
  return { rgb: new Uint8Array(rgb), alpha: new Uint8Array(alpha) };
}

// The setting at the canvas size, cover-cropped as delivery crops a take
// (Lanczos), and its marker's mask carried the same way by nearest neighbour,
// so it stays 0 and 255.
export async function canvasPixels(
  setting: Uint8Array,
  markerMask: Uint8Array,
  canvas: { width: number; height: number },
  signal: AbortSignal,
): Promise<{ rgb: Uint8Array; mask: Uint8Array }> {
  signal.throwIfAborted();
  const box = `${canvas.width}x${canvas.height}`;
  const cover = ["-resize", `${box}^`, "-gravity", "center", "-extent", box];
  const [rgb, mask] = await Promise.all([
    withFile(setting, (file) =>
      magick(
        [
          source(setting, file),
          "-auto-orient",
          "-background",
          "white",
          "-alpha",
          "remove",
          "-alpha",
          "off",
          "-filter",
          "Lanczos",
          ...cover,
          "-depth",
          "8",
          "rgb:-",
        ],
        signal,
      ),
    ),
    withFile(markerMask, (file) =>
      magick(
        [
          source(markerMask, file),
          "-colorspace",
          "Gray",
          "-alpha",
          "off",
          "-filter",
          "Point",
          ...cover,
          "-threshold",
          "50%",
          "-depth",
          "8",
          "gray:-",
        ],
        signal,
      ),
    ),
  ]);
  const area = canvas.width * canvas.height;
  if (rgb.length !== area * 3 || mask.length !== area) {
    throw new Error("the setting came back at another size");
  }
  return { rgb: new Uint8Array(rgb), mask: new Uint8Array(mask) };
}
