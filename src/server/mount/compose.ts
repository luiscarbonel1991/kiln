import { isMarkerPixel, NOISE_FLOOR } from "@/domain/marker-pixels";
import {
  type MountChoices,
  type MountWarning,
  mountWarnings,
  type Placement,
  placeProduct,
} from "@/domain/mount";
import {
  type Corners,
  composeMount,
  lightGain,
  MountTimeout,
} from "@/domain/mount-pixels";
import type { PixelRect } from "@/domain/qc-pixels";
import type { SceneMarker } from "@/domain/scene-marker";
import { canvasPixels, cutoutBox, productPixels } from "@/server/mount/pixels";
import { rgbPng } from "@/server/mount/rgb-png";

// A mount composed end to end, from bytes already fetched: the photo and the
// setting resampled once in ImageMagick children, the light, fill, shadow and
// product in this process, the PNG compressed off the loop. Bounded as the
// marker's finder is: a deadline checked inside the pixel pass, a race
// around the awaits, the children killed when it runs out.

export const MOUNT_DEADLINE_MS = 20_000;

// The contact shadow: soft and short, never more than 0.35 dark.
const SHADOW_OPACITY = 0.3;
const SHADOW_SHARE = 0.02;
const SHADOW_RADIUS = { min: 3, max: 24 } as const;
// Marker-coloured pixels a resample leaves just outside the carried mask.
const MASK_GROW_PX = 4;

export interface ComposedMount {
  png: Uint8Array;
  placement: Placement;
  gain: [number, number, number];
  shadow: { radiusPx: number; opacity: number };
  residual: { filledPx: number; magentaPx: number };
  warnings: MountWarning[];
}

// The marker's mask on the canvas, grown into the marker-coloured pixels
// touching it: the setting is resized with Lanczos and its mask point by
// point, so the marker's edge on the canvas can fall a pixel or two outside.
function growMask(
  rgb: Uint8Array,
  mask: Uint8Array,
  width: number,
  height: number,
): void {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width; x < width; x++, i++) {
      if (mask[i] === 0) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return;
  for (let pass = 0; pass < MASK_GROW_PX; pass++) {
    const next: number[] = [];
    const ya = Math.max(0, y0 - pass);
    const yb = Math.min(height - 1, y1 + pass);
    const xa = Math.max(0, x0 - pass);
    const xb = Math.min(width - 1, x1 + pass);
    for (let y = ya; y <= yb; y++) {
      for (let x = xa; x <= xb; x++) {
        const i = y * width + x;
        if (mask[i] === 0) continue;
        for (const [nx, ny] of [
          [x - 1, y],
          [x + 1, y],
          [x, y - 1],
          [x, y + 1],
        ]) {
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (mask[j] !== 0) continue;
          if (isMarkerPixel(rgb[3 * j], rgb[3 * j + 1], rgb[3 * j + 2])) {
            next.push(j);
          }
        }
      }
    }
    if (next.length === 0) return;
    for (const j of next) mask[j] = 255;
  }
}

// The frame the product is resampled into: its own size, or, tilted, the
// box the turned product fits in, with the photo's box grown to match.
function frameOf(
  box: PixelRect,
  size: { w: number; h: number },
  tiltDeg: number,
): { box: PixelRect; size: { w: number; h: number } } {
  if (tiltDeg === 0) return { box, size };
  const t = (Math.abs(tiltDeg) * Math.PI) / 180;
  const w = Math.ceil(size.w * Math.cos(t) + size.h * Math.sin(t));
  const h = Math.ceil(size.w * Math.sin(t) + size.h * Math.cos(t));
  const sx = size.w / box.w;
  const sy = size.h / box.h;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return {
    box: { x: cx - w / sx / 2, y: cy - h / sy / 2, w: w / sx, h: h / sy },
    size: { w, h },
  };
}

export async function composeOnSetting(
  input: {
    setting: Uint8Array;
    markerMask: Uint8Array;
    photo: Uint8Array;
    cutoutMask: Uint8Array;
    marker: SceneMarker;
    canvas: { width: number; height: number };
    choices: MountChoices;
  },
  deps: { now?: () => number; deadlineMs?: number } = {},
): Promise<ComposedMount> {
  const now = deps.now ?? Date.now;
  const deadlineMs = deps.deadlineMs ?? MOUNT_DEADLINE_MS;
  const deadline = now() + deadlineMs;
  const inTime = () => {
    if (now() >= deadline) throw new MountTimeout();
  };
  const controller = new AbortController();
  const { canvas, choices, marker } = input;

  const run = async (): Promise<ComposedMount> => {
    inTime();
    const box = await cutoutBox(input.cutoutMask);
    inTime();
    const placement = placeProduct({
      marker,
      cutoutBox: box,
      canvas,
      nudge: choices.nudge,
    });
    const frame = frameOf(box, placement.productPx, placement.tiltDeg);
    const [product, scene] = await Promise.all([
      productPixels(
        input.photo,
        input.cutoutMask,
        frame.box,
        frame.size,
        placement.tiltDeg,
        controller.signal,
      ),
      canvasPixels(input.setting, input.markerMask, canvas, controller.signal),
    ]);
    inTime();

    const { width, height } = canvas;
    growMask(scene.rgb, scene.mask, width, height);
    const image = { width, height, rgb: scene.rgb };
    const gain: [number, number, number] =
      choices.light === "photo" ? [1, 1, 1] : lightGain(image, scene.mask);
    const scale = placement.canvasScale;
    const { crop } = placement;
    const onCanvas = ([x, y]: [number, number]): [number, number] => [
      (x + 0.5 - crop.x) * scale - 0.5,
      (y + 0.5 - crop.y) * scale - 0.5,
    ];
    const c = marker.found?.corners;
    if (!c) throw new Error("a mount needs a found marker");
    const quad: Corners = {
      tl: onCanvas(c.tl),
      tr: onCanvas(c.tr),
      br: onCanvas(c.br),
      bl: onCanvas(c.bl),
    };
    const shadow = {
      radiusPx: Math.min(
        SHADOW_RADIUS.max,
        Math.max(
          SHADOW_RADIUS.min,
          Math.round(
            SHADOW_SHARE *
              Math.min(placement.productPx.w, placement.productPx.h),
          ),
        ),
      ),
      opacity: SHADOW_OPACITY,
    };
    const residual = composeMount({
      canvas: image,
      markerMask: scene.mask,
      quad,
      product: { ...product, width: frame.size.w, height: frame.size.h },
      at: {
        x: Math.round(placement.centre[0] - frame.size.w / 2),
        y: Math.round(placement.centre[1] - frame.size.h / 2),
      },
      gain,
      front: choices.front,
      shadow,
      deadline,
      now,
    });
    const floor = Math.max(64, NOISE_FLOOR * width * height);
    const warnings = mountWarnings({
      marker,
      placement,
      cutoutBox: box,
      magentaShows: residual.magentaPx > floor,
    });
    const png = await rgbPng(scene.rgb, width, height);
    inTime();
    return { png, placement, gain, shadow, residual, warnings };
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new MountTimeout());
        }, deadlineMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
