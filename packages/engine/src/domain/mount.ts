// Laying the product's own photo on a setting's marker: where it goes, at what
// size and tilt, measured from the marker the finder recorded. Pure: numbers
// in, numbers out; the pixels are composed elsewhere.

import { z } from "zod";
import { Unit } from "@/domain/product";
import type { PixelRect } from "@/domain/qc-pixels";
import type { SceneMarker } from "@/domain/scene-marker";

export const COMPOSER_ID = "mount-1";
// The product overhangs the marker a little, so the marker's edge is covered
// and its own shadow still shows around the product.
export const OVERHANG = 1.03;
// Top against bottom edge, left against right.
export const EDGE_SKEW_MAX = 0.04;
export const ASPECT_OFF_MAX = 0.12;
// Per side, of the marker's size on that side.
export const BAND_FILL_MAX = 0.06;
// The larger of the two.
export const SLIVER = { px: 3, productShare: 0.006 } as const;
// Of the whole setting, marker-coloured pixels left out.
export const LIGHT_BRIGHTEST_SHARE = 0.05;
export const TILT_MIN_DEG = 0.5;
export const TILT_MAX_DEG = 8;
export const CUTOUT_SHAPE_OFF_MAX = 0.08;
export const GAIN_RANGE = { min: 0.85, max: 1.15 } as const;
export const COVERING_FILL_BELOW = 0.97;
export const NUDGE_STEP = 0.02;
export const SMALL_AT_1K = {
  longSideAtMost: 1536,
  markerShareBelow: 0.25,
} as const;

export const Hundredths = (min: number, max: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine(
      (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9,
      "a multiple of 0.01",
    );

// Fractions: dx and dy of the marker's width and height, size of the width.
export const MountNudge = z
  .object({
    dx: Hundredths(-0.5, 0.5),
    dy: Hundredths(-0.5, 0.5),
    size: Hundredths(-0.3, 0.3),
  })
  .strict();
export type MountNudge = z.infer<typeof MountNudge>;

export const MountFront = z.enum(["nothing", "covering"]);
export type MountFront = z.infer<typeof MountFront>;

export const MountLight = z.enum(["matched", "photo"]);
export type MountLight = z.infer<typeof MountLight>;

export const MountChoices = z
  .object({ nudge: MountNudge, front: MountFront, light: MountLight })
  .strict();
export type MountChoices = z.infer<typeof MountChoices>;

export const FIRST_CHOICES: MountChoices = {
  nudge: { dx: 0, dy: 0, size: 0 },
  front: "nothing",
  light: "matched",
};

export const MountWarning = z.enum([
  "soft-photo",
  "small-at-1k",
  "magenta-shows",
  "cutout-shape",
]);
export type MountWarning = z.infer<typeof MountWarning>;

const Size = z.object({
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});
const Rgb = z.tuple([z.number(), z.number(), z.number()]);

// How a mounted take was composed, kept with it: the setting it stands on
// (the model that answered, its measured cost), the cut-out, the product's
// version and size, and every figure the composer used.
export const MountRecord = z.object({
  v: z.literal(1),
  composer: z.string().min(1),
  setting: z.object({
    jobId: z.string().min(1),
    model: z.object({ provider: z.string().min(1), model: z.string().min(1) }),
    costMicros: z.number().int().nonnegative().nullable(),
  }),
  cutout: z.object({
    id: z.string().min(1),
    segmenter: z.string().min(1),
    photoUrl: z.string().min(1),
  }),
  product: z.object({
    hash: z.string().nullable(),
    size: z.object({
      w: z.number().positive(),
      h: z.number().positive(),
      d: z.number().positive().optional(),
      unit: Unit,
    }),
  }),
  scene: Size,
  canvas: Size,
  placement: z.object({
    centre: z.tuple([z.number(), z.number()]),
    tiltDeg: z.number(),
    productPx: z.object({ w: z.number(), h: z.number() }),
    pxPerUnit: z.number().positive(),
    photoScale: z.number().positive(),
    overhang: z.number().positive(),
  }),
  nudge: MountNudge,
  front: MountFront,
  light: z.object({ mode: MountLight, gain: Rgb }),
  shadow: z.object({
    radiusPx: z.number().nonnegative(),
    opacity: z.number().min(0).max(1),
  }),
  residual: z.object({
    filledPx: z.number().int().nonnegative(),
    magentaPx: z.number().int().nonnegative(),
  }),
  warnings: z.array(MountWarning),
  mountedAt: z.string(),
});
export type MountRecord = z.infer<typeof MountRecord>;

// A stored record, or null when there is none or it no longer reads.
export function readMountRecord(value: unknown): MountRecord | null {
  return MountRecord.safeParse(value).data ?? null;
}

type Point = [number, number];
type Corners = NonNullable<SceneMarker["found"]>["corners"];

const length = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const angleDeg = (a: Point, b: Point) =>
  (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
const skew = (a: number, b: number) =>
  Math.max(a, b) > 0 ? Math.abs(a - b) / Math.max(a, b) : 0;

// The in-plane lean of the marker: the mean of its top and bottom edges'
// angles (the corners sit a few pixels inside a rounded box, so one edge
// alone reads too much).
function leanDeg(c: Corners): number {
  return (angleDeg(c.tl, c.tr) + angleDeg(c.bl, c.br)) / 2;
}

// Why a marker cannot take a front photo; null when it can.
export function markerRefusal(
  marker: SceneMarker,
): "angle" | "shape" | "none" | null {
  const found = marker.found;
  if (marker.status !== "found" || !found) return "none";
  const c = found.corners;
  if (
    skew(length(c.tl, c.tr), length(c.bl, c.br)) > EDGE_SKEW_MAX ||
    skew(length(c.tl, c.bl), length(c.tr, c.br)) > EDGE_SKEW_MAX ||
    Math.abs(leanDeg(c)) > TILT_MAX_DEG
  ) {
    return "angle";
  }
  const asked = marker.asked.size.w / marker.asked.size.h;
  const seen = found.box.w / found.box.h;
  if (Math.abs(seen / asked - 1) > ASPECT_OFF_MAX) return "shape";
  return null;
}

export interface Placement {
  // Canvas px.
  centre: [number, number];
  // 0 under TILT_MIN_DEG.
  tiltDeg: number;
  productPx: { w: number; h: number };
  // The marker's, in setting px.
  pxPerUnit: number;
  // Setting px to canvas px (cover).
  canvasScale: number;
  // Canvas px per photo px (over 1 = upsampled).
  photoScale: number;
  // The setting's cover crop, in setting px.
  crop: { x: number; y: number; w: number; h: number };
}

// The setting cover-cropped to the canvas: scaled to fill it, centred.
export function coverCrop(
  scene: { width: number; height: number },
  canvas: { width: number; height: number },
): { scale: number; crop: Placement["crop"] } {
  const scale = Math.max(
    canvas.width / scene.width,
    canvas.height / scene.height,
  );
  const w = canvas.width / scale;
  const h = canvas.height / scale;
  return {
    scale,
    crop: { x: (scene.width - w) / 2, y: (scene.height - h) / 2, w, h },
  };
}

export function placeProduct(input: {
  marker: SceneMarker;
  cutoutBox: PixelRect;
  canvas: { width: number; height: number };
  nudge: MountNudge;
}): Placement {
  const { marker, cutoutBox, canvas, nudge } = input;
  const found = marker.found;
  if (marker.status !== "found" || !found) {
    throw new Error("a mount needs a found marker");
  }
  const { scale, crop } = coverCrop(marker.scene, canvas);
  const c = found.corners;
  // A pixel's centre is at +0.5.
  const qx = (c.tl[0] + c.tr[0] + c.br[0] + c.bl[0]) / 4 + 0.5;
  const qy = (c.tl[1] + c.tr[1] + c.br[1] + c.bl[1]) / 4 + 0.5;
  const centre: [number, number] = [
    (qx - crop.x) * scale + nudge.dx * found.box.w * scale,
    (qy - crop.y) * scale + nudge.dy * found.box.h * scale,
  ];
  const width =
    marker.asked.size.w * found.pxPerUnit * scale * OVERHANG * (1 + nudge.size);
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round((width * cutoutBox.h) / cutoutBox.w));
  const lean = leanDeg(c);
  return {
    centre,
    tiltDeg: Math.abs(lean) < TILT_MIN_DEG ? 0 : lean,
    productPx: { w, h },
    pxPerUnit: found.pxPerUnit,
    canvasScale: scale,
    photoScale: w / cutoutBox.w,
    crop,
  };
}

export function mountWarnings(input: {
  marker: SceneMarker;
  placement: Placement;
  cutoutBox: PixelRect;
  magentaShows: boolean;
}): MountWarning[] {
  const { marker, placement, cutoutBox, magentaShows } = input;
  const warnings: MountWarning[] = [];
  if (placement.photoScale > 1) warnings.push("soft-photo");
  const { width, height } = marker.scene;
  const box = marker.found?.box;
  if (
    box &&
    width > 0 &&
    Math.max(width, height) <= SMALL_AT_1K.longSideAtMost &&
    box.w / width < SMALL_AT_1K.markerShareBelow
  ) {
    warnings.push("small-at-1k");
  }
  if (magentaShows) warnings.push("magenta-shows");
  const asked = marker.asked.size.w / marker.asked.size.h;
  const cut = cutoutBox.w / cutoutBox.h;
  if (Math.abs(cut / asked - 1) > CUTOUT_SHAPE_OFF_MAX) {
    warnings.push("cutout-shape");
  }
  return warnings;
}
