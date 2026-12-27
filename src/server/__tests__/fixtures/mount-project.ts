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
import { saveRealism } from "@/server/__tests__/fixtures/realism-project";
import {
  plannedProject,
  SETTING_URL,
  settingJob,
  settingProduct,
  settingRequest,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";
import type { ClaimedMount } from "@/server/mount-task-repository";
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

// The stored images a mount fetches, by their address.
export type Shelf = Map<string, Uint8Array>;

export interface ComposedFrame {
  // The mode its rows are written in.
  mode: string;
  projectId: string;
  productId: string;
  sku: string;
  photoUrl: string;
  settingJobId: string;
  // The setting's batch, and its lease while it runs.
  batchId: string;
  settingToken: string;
  settingUrl: string;
  marker: SceneMarker;
  cutoutId: string | null;
}

// An Etsy hero set to Composed whose setting asked to be mounted when it
// lands (the wall, its marker found), made a minute ago, and its photo's cut-out: what Kiln's own
// mount starts from. Every image is put on the shelf. `take` is a drawn take
// the frame already shows.
export async function composedFrame(
  studio: Studio,
  shelf: Shelf,
  input: {
    tag: string;
    mode: string;
    plate: { photo: Uint8Array; mask: Uint8Array };
    segmenter: string;
    setting?: "queued" | "running" | "done";
    memberId?: string;
    marker?: (m: SceneMarker) => SceneMarker;
    cutout?: "queued" | "running" | "done" | "failed" | "none";
    take?: string;
  },
): Promise<ComposedFrame> {
  const { tag, mode } = input;
  const sku = `CMP-${tag}`;
  const photoUrl = `https://stub.local/products/plate-${tag}.png`;
  const product = await settingProduct(studio, sku, {
    source: { kind: "photo", assetUrl: photoUrl },
  });
  const projectId = await plannedProject(studio, product);
  await saveRealism(projectId, { project: "composed" });
  const bytes = settingBytes("wall");
  const maskUrl = `https://stub.local/masks/${tag}.png`;
  const marked = markedSetting(bytes, askedOf(5, 3), maskUrl);
  const marker = input.marker ? input.marker(marked.marker) : marked.marker;
  const settingUrl = SETTING_URL(tag);
  shelf.set(settingUrl, bytes);
  shelf.set(maskUrl, marked.maskPng);
  shelf.set(photoUrl, input.plate.photo);
  const status = input.setting ?? "done";
  const setting = await settingJob(studio, {
    mode,
    projectId,
    cardId: "setting:etsy.hero",
    status,
    memberId: input.memberId ?? null,
    request: { ...settingRequest(), mount: true },
    ...(status === "done"
      ? {
          outputUrl: settingUrl,
          marker: marker as unknown as Prisma.InputJsonValue,
          actualMicros: 61_000,
          finishedAt: new Date(Date.now() - 60_000),
        }
      : {}),
  });
  const cutout = input.cutout ?? "done";
  let cutoutId: string | null = null;
  if (cutout !== "none") {
    const cutoutMask = `https://stub.local/cutouts/${tag}.png`;
    shelf.set(cutoutMask, input.plate.mask);
    cutoutId = await cutoutRow(studio, {
      productId: product.id,
      photoUrl,
      status: cutout,
      segmenter: input.segmenter,
      maskUrl: cutoutMask,
    });
  }
  if (input.take) {
    const { db } = await import("@/lib/db");
    await db.card.update({
      where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
      data: { outputs: [input.take], status: "done" },
    });
  }
  return {
    mode,
    projectId,
    productId: product.id,
    sku,
    photoUrl,
    settingJobId: setting.jobId,
    batchId: setting.batchId,
    settingToken: setting.token,
    settingUrl,
    marker,
    cutoutId,
  };
}

// A mount Kiln owes a setting, written straight into the table: waiting, or
// running under a lease as a claim leaves it (`leaseUntil` in the past: the
// server that held it died). It goes with its project.
export async function mountTaskRow(
  studio: Studio,
  frame: Pick<ComposedFrame, "mode" | "projectId" | "settingJobId">,
  status: "queued" | "running",
  leaseUntil: Date = new Date(Date.now() + 120_000),
): Promise<ClaimedMount> {
  const { db } = await import("@/lib/db");
  const leaseToken = `lease-${Math.random().toString(36).slice(2)}`;
  const running = status === "running";
  const row = await db.mountTask.create({
    data: {
      makerId: studio.makerId,
      projectId: frame.projectId,
      cardId: "etsy.hero",
      settingJobId: frame.settingJobId,
      mode: frame.mode,
      status,
      attempt: running ? 1 : 0,
      ...(running ? { leaseToken, leaseUntil, startedAt: new Date() } : {}),
    },
  });
  return {
    id: row.id,
    leaseToken,
    attempt: row.attempt,
    makerId: row.makerId,
    projectId: row.projectId,
    cardId: row.cardId,
    settingJobId: row.settingJobId,
  };
}
