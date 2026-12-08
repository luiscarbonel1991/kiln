import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { type RasterType, rasterType } from "@/domain/image-type";
import {
  CutoutFailure,
  MASK_BYTES,
  PHOTO_BYTES,
  SIDE,
} from "@/server/cutout/segmenter";

// A photo in and a mask out, through ImageMagick (already a system
// dependency). The photo is read as it is shown (its EXIF orientation
// applied) and never written: the mask is the only file a cut-out makes.

const execFileP = promisify(execFile);

// The longer side a photo may have, as shown.
export const MAX_PHOTO_SIDE = 8000;

// The decoder is named, never guessed from the bytes by ImageMagick.
const DECODER: Record<RasterType, string> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
};

// EXIF orientations that show the photo turned a quarter.
const TURNED = new Set(["LeftTop", "RightTop", "RightBottom", "LeftBottom"]);

// One ImageMagick run may take this long, well inside the loop's two
// minutes: a photo that makes the decoder spin must not hold the one slot
// every studio shares. Past it the run is killed (SIGKILL: nothing to tidy,
// and no way to ignore it) and the cut-out fails as took too long.
const MAGICK_TIMEOUT_MS = 30_000;

async function magick(args: string[]): Promise<Buffer> {
  try {
    const { stdout } = await execFileP("magick", args, {
      encoding: "buffer",
      maxBuffer: 16 << 20,
      timeout: MAGICK_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    return stdout;
  } catch (error) {
    // `killed` is set when execFile itself ended the run at the limit.
    if ((error as { killed?: boolean } | null)?.killed) {
      throw new CutoutFailure("timeout", { cause: error });
    }
    throw error;
  }
}

async function withFile<T>(
  bytes: Uint8Array,
  run: (src: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "kiln-cutout-"));
  try {
    const src = join(dir, "in");
    await writeFile(src, bytes);
    return await run(src);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface ReadPhoto {
  // The photo's size as it is shown.
  width: number;
  height: number;
  // The whole photo at SIDE x SIDE, three bytes a pixel, alpha on white.
  rgb: Uint8Array;
}

// Refuses, as a photo Kiln cannot open, anything but a PNG, JPEG or WebP and
// anything over MAX_PHOTO_SIDE on its longer side; the size is read from the
// header before a pixel is decoded.
export async function readPhoto(bytes: Uint8Array): Promise<ReadPhoto> {
  const type = rasterType(bytes);
  if (!type) throw new CutoutFailure("photo");
  try {
    return await withFile(bytes, async (file) => {
      const src = `${DECODER[type]}:${file}`;
      const [w, h, orientation] = (
        await magick(["-ping", src, "-format", "%w %h %[orientation]", "info:"])
      )
        .toString()
        .trim()
        .split(/\s+/);
      const turned = TURNED.has(orientation);
      const width = Number(turned ? h : w);
      const height = Number(turned ? w : h);
      if (
        !(Number.isInteger(width) && Number.isInteger(height)) ||
        width < 1 ||
        height < 1 ||
        Math.max(width, height) > MAX_PHOTO_SIDE
      ) {
        throw new CutoutFailure("photo");
      }
      const rgb = await magick([
        src,
        "-auto-orient",
        "-background",
        "white",
        "-alpha",
        "remove",
        "-alpha",
        "off",
        "-resize",
        `${SIDE}x${SIDE}!`,
        "-depth",
        "8",
        "rgb:-",
      ]);
      if (rgb.length !== PHOTO_BYTES) throw new CutoutFailure("photo");
      return { width, height, rgb: new Uint8Array(rgb) };
    });
  } catch (error) {
    if (error instanceof CutoutFailure) throw error;
    throw new CutoutFailure("photo", { cause: error });
  }
}

// The segmenter's SIDE x SIDE answer as the mask Kiln keeps: a PNG of the
// size asked for, one 8-bit grey channel, no alpha.
export async function maskPng(
  grey: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  if (grey.length !== MASK_BYTES) {
    throw new Error(`a mask of ${grey.length} bytes is not ${SIDE} x ${SIDE}`);
  }
  return withFile(grey, async (file) => {
    const png = await magick([
      "-size",
      `${SIDE}x${SIDE}`,
      "-depth",
      "8",
      `gray:${file}`,
      "-resize",
      `${width}x${height}!`,
      "-colorspace",
      "Gray",
      "-alpha",
      "off",
      "-depth",
      "8",
      "-define",
      "png:color-type=0",
      "-define",
      "png:bit-depth=8",
      "png:-",
    ]);
    return new Uint8Array(png);
  });
}
