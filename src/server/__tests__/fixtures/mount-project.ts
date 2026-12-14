import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Prisma } from "@prisma/client";
import { findMarker } from "@/domain/marker-pixels";
import type { PixelRect } from "@/domain/qc-pixels";
import {
  type MarkerAsk,
  markerRecord,
  type SceneMarker,
} from "@/domain/scene-marker";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";
import { decodeImage } from "@/server/qc/decode";
import { greyPng } from "@/server/qc/grey-png";

// What a mount is made from, for the mount tests: the two settings issue 18
// committed (real model output, src/server/__fixtures__), their markers found
// by the real finder, and a product photo drawn here with its cut-out's mask.
// No maker's photo is committed: the plate is a gradient on a grey ground.
// The database is imported lazily: a file that imports this fixture still
// loads without one.

const FIXTURES = join(import.meta.dirname, "..", "..", "__fixtures__");

export function settingBytes(which: "wall" | "desk"): Uint8Array {
  return new Uint8Array(
    readFileSync(join(FIXTURES, `setting-${which}-magenta.png`)),
  );
}

// The size a setting asked its marker to stand for.
export function askedOf(
  w: number,
  h: number,
  over: Partial<MarkerAsk> = {},
): MarkerAsk {
  return {
    colour: "#ff00ff",
    colourName: "magenta",
    size: { w, h, ...(w === 5 && h === 3 ? { d: 0.25 } : {}), unit: "in" },
    shape: "rounded rectangle plaque",
    view: "front",
    camera: "eye",
    distance: "medium",
    place: "beside a front door",
    ...over,
  };
}

// A setting's marker as the worker records it, and its mask as stored.
export function markedSetting(
  bytes: Uint8Array,
  asked: MarkerAsk,
  maskUrl: string,
): { marker: SceneMarker; maskPng: Uint8Array } {
  const img = decodeImage(bytes, "image/png", 8192);
  if (!img) throw new Error("the setting does not decode");
  const finding = findMarker(img);
  if (finding.status !== "found" || !finding.mask) {
    throw new Error(`the setting's marker is ${finding.status}`);
  }
  return {
    marker: markerRecord(
      asked,
      { width: img.width, height: img.height },
      finding,
      maskUrl,
      "2026-12-13T09:00:00.000Z",
    ),
    maskPng: greyPng(finding.mask, img.width, img.height),
  };
}

// A product photo: a plate (a warm gradient, top to bottom) on a grey
// ground, and its cut-out's mask at the photo's size (255 on the plate).
export function platePhoto(input: {
  width: number;
  height: number;
  plate: PixelRect;
  format?: "png" | "jpeg";
}): { photo: Uint8Array; mask: Uint8Array } {
  const { width, height, plate } = input;
  const photo = new Uint8Array(
    execFileSync(
      "magick",
      [
        "-size",
        `${width}x${height}`,
        "xc:#8C8C8A",
        "(",
        "-size",
        `${plate.w}x${plate.h}`,
        "gradient:#D9B98C-#7A5230",
        ")",
        "-geometry",
        `+${plate.x}+${plate.y}`,
        "-composite",
        ...(input.format === "jpeg" ? ["-quality", "95", "jpeg:-"] : ["png:-"]),
      ],
      { maxBuffer: 256 << 20 },
    ),
  );
  const grey = new Uint8Array(width * height);
  for (let y = plate.y; y < plate.y + plate.h; y++) {
    grey.fill(255, y * width + plate.x, y * width + plate.x + plate.w);
  }
  return { photo, mask: greyPng(grey, width, height) };
}

// The record a mounted take keeps, as the spec writes it.
export function mountRecord(
  over: Record<string, unknown> = {},
): Prisma.InputJsonObject {
  return {
    v: 1,
    composer: "mount-1",
    setting: {
      jobId: "job-1",
      model: { provider: "openai", model: "gpt-image-2" },
      costMicros: 61_000,
    },
    cutout: {
      id: "cutout-1",
      segmenter: "birefnet-lite@de15b22",
      photoUrl: "https://stub.local/plate.png",
    },
    product: { hash: "hash-1", size: { w: 5, h: 3, d: 0.25, unit: "in" } },
    scene: { width: 1024, height: 1536 },
    canvas: { width: 2000, height: 2500 },
    placement: {
      centre: [1000, 1097],
      tiltDeg: 0,
      productPx: { w: 471, h: 283 },
      pxPerUnit: 46.8,
      photoScale: 0.235,
      overhang: 1.03,
    },
    nudge: { dx: 0, dy: 0, size: 0 },
    front: "nothing",
    light: { mode: "matched", gain: [1.012, 1.004, 0.984] },
    shadow: { radiusPx: 6, opacity: 0.3 },
    residual: { filledPx: 2448, magentaPx: 0 },
    warnings: ["small-at-1k"],
    mountedAt: "2026-12-13T10:00:00.000Z",
    ...over,
  } as Prisma.InputJsonObject;
}

// A product photo's cut-out written straight into the table, as the loop
// leaves it.
export async function cutoutRow(
  studio: Studio,
  input: {
    productId: string;
    photoUrl: string;
    status: "queued" | "running" | "done" | "failed";
    segmenter: string;
    maskUrl?: string | null;
    error?: string | null;
  },
): Promise<string> {
  const { db } = await import("@/lib/db");
  const row = await db.photoCutout.create({
    data: {
      makerId: studio.makerId,
      productId: input.productId,
      photoUrl: input.photoUrl,
      status: input.status,
      segmenter: input.segmenter,
      maskUrl: input.status === "done" ? (input.maskUrl ?? null) : null,
      error: input.status === "failed" ? (input.error ?? "other") : null,
      ...(input.status === "done" || input.status === "failed"
        ? { finishedAt: new Date(), startedAt: new Date() }
        : {}),
    },
    select: { id: true },
  });
  return row.id;
}
