import { clearReflection } from "@/domain/marker-reflection";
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
  growFringe,
  growMask,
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
// How far the marker's blended edge may reach past that, of the canvas's
// shorter side (10 px at 2000): 7 px measured on a generated setting.
const FRINGE_SHARE_OF_SIDE = 0.005;
// Marker left showing is said from this share of the product's outline, a
// pixel thick: a thin line along one side is already seen.
const SHOWS_FROM_OUTLINE = 0.25;

export interface ComposedMount {
  png: Uint8Array;
  placement: Placement;
  gain: [number, number, number];
  shadow: { radiusPx: number; opacity: number };
  residual: { filledPx: number; magentaPx: number };
  warnings: MountWarning[];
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
    const box = await cutoutBox(input.cutoutMask, controller.signal);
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
    const image = { width, height, rgb: scene.rgb };
    growMask(image, scene.mask, MASK_GROW_PX);
    growFringe(
      image,
      scene.mask,
      Math.max(4, Math.round(FRINGE_SHARE_OF_SIDE * Math.min(width, height))),
    );
    clearReflection(image, scene.mask, inTime);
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
    const { w, h } = placement.productPx;
    const floor = Math.max(64, SHOWS_FROM_OUTLINE * 2 * (w + h));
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
