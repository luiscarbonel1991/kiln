// The record of a setting's marker: what the setting asked for (snapshotted
// when it was queued) and where the marker was found in the stored image, in
// that image's own pixels, origin top-left. The mount step reads it to lay
// the product's photo where the marker stands, at its scale.

import { z } from "zod";
import type { MarkerFinding } from "@/domain/marker-pixels";
import { type Product, Unit } from "@/domain/product";
import {
  CameraStop,
  DistanceStop,
  type SceneKnobs,
} from "@/domain/scene-knobs";

export const MARKER_COLOUR = {
  colour: "#ff00ff",
  colourName: "magenta",
} as const;

// Which finder made a record; a later finder bumps it.
export const FINDER_ID = "colour-1";

export const MarkerAsk = z.object({
  colour: z.string().min(1),
  colourName: z.string().min(1),
  // The product's real box the marker stands for.
  size: z.object({
    w: z.number().positive(),
    h: z.number().positive(),
    d: z.number().positive().optional(),
    unit: Unit,
  }),
  shape: z.string().min(1),
  view: z.literal("front"),
  camera: CameraStop.nullable(),
  distance: DistanceStop.nullable(),
  place: z.string().nullable(),
});
export type MarkerAsk = z.infer<typeof MarkerAsk>;

const Point = z.tuple([z.number(), z.number()]);

export const MarkerStatus = z.enum([
  "found",
  "missing",
  "ambiguous",
  "cut-off",
  "unchecked",
]);
export type MarkerStatus = z.infer<typeof MarkerStatus>;

export const SceneMarker = z.object({
  v: z.literal(1),
  finder: z.string().min(1),
  status: MarkerStatus,
  asked: MarkerAsk,
  // The stored image's pixels (0 x 0 only when its header could not be read).
  scene: z.object({
    width: z.number().int().nonnegative(),
    height: z.number().int().nonnegative(),
  }),
  found: z
    .object({
      box: z.object({
        x: z.number().int(),
        y: z.number().int(),
        w: z.number().int(),
        h: z.number().int(),
      }),
      corners: z.object({ tl: Point, tr: Point, br: Point, bl: Point }),
      areaPx: z.number().nonnegative(),
      // The visible marker over the quad of its corners: below 1 when
      // something stands in front of part of it.
      fill: z.number().min(0).max(1),
      // An 8-bit grey PNG at the scene's size, 255 = visible marker.
      maskUrl: z.string().min(1),
      pxPerUnit: z.number().positive(),
      aspect: z.object({ asked: z.number(), seen: z.number() }),
    })
    .optional(),
  others: z.number().int().nonnegative().optional(),
  why: z.enum(["timeout", "decode", "error"]).optional(),
  checkedAt: z.string(),
});
export type SceneMarker = z.infer<typeof SceneMarker>;

// A stored record, or null when there is none or it no longer reads.
export function readSceneMarker(value: unknown): SceneMarker | null {
  return SceneMarker.safeParse(value).data ?? null;
}

// What a setting asks of its marker: the product's whole box (a product with
// parts gives the box of all of them), its shape, facing the camera, and the
// stops the setting applied.
export function markerAsk(
  product: Product,
  stops: SceneKnobs,
  place: string | null,
): MarkerAsk {
  const { w, h, d, unit } = product.dimensions;
  return {
    ...MARKER_COLOUR,
    size: { w, h, ...(d !== undefined ? { d } : {}), unit },
    shape: product.shape,
    view: "front",
    camera: stops.camera ?? null,
    distance: stops.distance ?? null,
    place,
  };
}

export function uncheckedMarker(
  asked: MarkerAsk,
  scene: { width: number; height: number },
  why: "timeout" | "decode" | "error",
  at: string,
): SceneMarker {
  return {
    v: 1,
    finder: FINDER_ID,
    status: "unchecked",
    asked,
    scene: { width: scene.width, height: scene.height },
    why,
    checkedAt: at,
  };
}

export function markerRecord(
  asked: MarkerAsk,
  scene: { width: number; height: number },
  finding: MarkerFinding,
  maskUrl: string | null,
  at: string,
): SceneMarker {
  const base = {
    v: 1 as const,
    finder: FINDER_ID,
    asked,
    scene: { width: scene.width, height: scene.height },
    others: finding.others,
    checkedAt: at,
  };
  if (finding.status !== "found") return { ...base, status: finding.status };
  const f = finding.found;
  if (!f || !maskUrl) return uncheckedMarker(asked, scene, "error", at);
  return {
    ...base,
    status: "found",
    found: {
      box: f.box,
      corners: f.corners,
      areaPx: f.areaPx,
      fill: f.fill,
      maskUrl,
      pxPerUnit: f.box.w / asked.size.w,
      aspect: { asked: asked.size.w / asked.size.h, seen: f.box.w / f.box.h },
    },
  };
}
