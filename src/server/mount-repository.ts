import { z } from "zod";
import {
  COMPOSER_ID,
  COVERING_FILL_BELOW,
  type MountChoices,
  type MountRecord,
  markerRefusal,
  OVERHANG,
  readMountRecord,
} from "@/domain/mount";
import { type SlotRef, settingRefusal, slotCardId } from "@/domain/plan";
import { type Dimensions, Unit } from "@/domain/product";
import { ACTIVE_JOB_STATUSES } from "@/domain/queue";
import type { SceneMarker } from "@/domain/scene-marker";
import { CUTOUTS_OFF } from "@/lib/cutout-words";
import { assertDatabaseUrl, db } from "@/lib/db";
import {
  MOUNT_ANGLE,
  MOUNT_FAILED,
  MOUNT_IN_QUEUE,
  MOUNT_SERVER_BUSY,
  MOUNT_SIZE_CHANGED,
  MOUNT_STUDIO_BUSY,
  mountShapeWords,
} from "@/lib/mount-words";
import { DESTINATIONS } from "@/lib/recipes";
import { fetchAsset, storeAsset } from "@/providers/asset-bytes";
import { currentCutout } from "@/server/cutout-view";
import { targetSize } from "@/server/deliver/frames";
import type { MakerRef } from "@/server/maker-repository";
import { composeOnSetting } from "@/server/mount/compose";
import { loadProjectBoard } from "@/server/project-repository";
import { settingOf } from "@/server/setting-repository";

// A person's mount: the product's own photo laid on the frame's latest
// setting, written as the frame's take. Free and local: no job, no key, no
// spend. Everything is read under the maker before anything is fetched; the
// fetches and the pixel work hold no transaction; only the final write locks
// the project's row.

// Why a mount was refused or failed, in the maker's words.
export class MountRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MountRefusal";
  }
}

const STORE_ATTEMPTS = 3;
// Each try at storing the composite: a hung store must not hold the
// studio's mount and a server slot.
const STORE_LIMIT_MS = 30_000;

// Each mount holds up to three ImageMagick children for a few seconds: one
// at a time per studio, two at a time on this server. Both are taken before
// the first await and given back in `finally`; they hold no data.
const SERVER_MOUNTS = 2;
const mounting = new Set<string>();
let serverMounts = 0;

const VersionSize = z.object({
  dimensions: z.object({
    w: z.number().positive(),
    h: z.number().positive(),
    d: z.number().positive().optional(),
    unit: Unit,
  }),
});

type Size = { w: number; h: number; unit: string };

// The size the project's product version was pinned at (the product's own
// for a project from before versions), and whether a setting's marker was
// asked at another: the depth is not compared, a marker is flat.
export function mountSize(
  product: { dimensions: Dimensions },
  version: { snapshot: unknown } | null | undefined,
): Size & { d?: number; unit: Dimensions["unit"] } {
  return (
    VersionSize.safeParse(version?.snapshot).data?.dimensions ??
    product.dimensions
  );
}

const sizeChanged = (size: Size, asked: Size) =>
  size.w !== asked.w || size.h !== asked.h || size.unit !== asked.unit;

// Why a setting's marker cannot take this product's photo, in the mount's
// order: no marker found, then the size the setting was asked at, then the
// angle, then the shape. null when it can.
export function mountRefusal(
  marker: SceneMarker,
  size: Size,
): "none" | "size" | "angle" | "shape" | null {
  const refusal = markerRefusal(marker);
  if (refusal === "none") return "none";
  if (sizeChanged(size, marker.asked.size)) return "size";
  return refusal;
}

async function storeComposite(
  store: typeof storeAsset,
  bytes: Uint8Array,
  limitMs: number,
): Promise<string> {
  let last: unknown;
  for (let i = 0; i < STORE_ATTEMPTS; i++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        store(bytes, "image/png", "mounts"),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("the store did not answer in time")),
            limitMs,
          );
        }),
      ]);
    } catch (error) {
      last = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}

// What a test may stand in for: the asset store, its time limit and the
// clock.
export interface MountDeps {
  fetchAsset?: typeof fetchAsset;
  storeAsset?: typeof storeAsset;
  storeLimitMs?: number;
  now?: () => number;
}

export async function mountProduct(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
  choices: MountChoices,
  deps: MountDeps = {},
): Promise<{ outputUrl: string }> {
  assertDatabaseUrl();
  if (mounting.has(maker.id)) {
    throw new MountRefusal(MOUNT_STUDIO_BUSY);
  }
  if (serverMounts >= SERVER_MOUNTS) {
    throw new MountRefusal(MOUNT_SERVER_BUSY);
  }
  mounting.add(maker.id);
  serverMounts++;
  try {
    return await mount(maker, projectId, ref, choices, deps);
  } finally {
    mounting.delete(maker.id);
    serverMounts--;
  }
}

async function mount(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
  sent: MountChoices,
  deps: MountDeps,
): Promise<{ outputUrl: string }> {
  const loaded = await loadProjectBoard(maker, projectId);
  if (!loaded) throw new MountRefusal("project not found");
  const { board, product, version } = loaded;
  if (product?.source.kind !== "photo") {
    throw new MountRefusal("Only a product made from a photo can be mounted.");
  }
  const photoUrl = product.source.assetUrl;
  const refusal = board.plan
    ? settingRefusal(board.plan, ref)
    : "Only a frame set in a place has a setting of its own.";
  if (refusal) throw new MountRefusal(refusal);
  const current = await currentCutout(maker, product.id, photoUrl);
  if (!current) throw new MountRefusal(CUTOUTS_OFF);

  const setting = await settingOf(maker, projectId, ref);
  if (!setting) {
    throw new MountRefusal("This frame has no setting to mount on.");
  }
  const marker = setting.marker;
  const found = marker?.status === "found" ? marker.found : undefined;
  const size = mountSize(product, version);
  const refused = marker ? mountRefusal(marker, size) : "none";
  if (!marker || !found || refused === "none") {
    throw new MountRefusal(
      "Kiln has no marker to mount on: make another setting.",
    );
  }
  const cutout = current.row;
  if (cutout?.status !== "done" || !cutout.maskUrl) {
    throw new MountRefusal(
      "Cut out your product's photo first, on its page; it is free.",
    );
  }
  const cardId = slotCardId(ref.destinationId, ref.slotKey);
  const active = await db.generationJob.count({
    where: {
      makerId: maker.id,
      projectId,
      cardId,
      status: { in: ACTIVE_JOB_STATUSES },
    },
  });
  if (active > 0) throw new MountRefusal(MOUNT_IN_QUEUE);

  // Nothing covers a marker the setting shows whole, so "keep what covers"
  // is not offered there; sent anyway, it mounts as nothing in front.
  const choices: MountChoices =
    sent.front === "covering" && found.fill >= COVERING_FILL_BELOW
      ? { ...sent, front: "nothing" }
      : sent;
  const asked = marker.asked.size;
  if (refused === "size") {
    throw new MountRefusal(MOUNT_SIZE_CHANGED);
  }
  if (refused === "angle") {
    throw new MountRefusal(MOUNT_ANGLE);
  }
  if (refused === "shape") {
    throw new MountRefusal(
      mountShapeWords(`${asked.w} x ${asked.h} ${asked.unit}`),
    );
  }

  const job = await db.generationJob.findFirst({
    where: { id: setting.jobId, makerId: maker.id },
    select: { actualMicros: true },
  });
  const slot = board.plan?.destinations
    .find((d) => d.destinationId === ref.destinationId)
    ?.slots.find((s) => s.key === ref.slotKey);
  const destination = DESTINATIONS.find((d) => d.id === ref.destinationId);
  const canvas = targetSize(slot?.aspect, destination ?? { formats: [] });
  const fetch = deps.fetchAsset ?? fetchAsset;
  const store = deps.storeAsset ?? storeAsset;
  const maskUrl = cutout.maskUrl;

  let outputUrl: string;
  let record: MountRecord;
  try {
    // One after the other: each is bounded (30 s) and a slow store is not
    // asked for four files at once.
    const bytes: Uint8Array[] = [];
    for (const url of [setting.outputUrl, found.maskUrl, photoUrl, maskUrl]) {
      bytes.push(new Uint8Array((await fetch(url)).bytes));
    }
    const [settingImage, markerMask, photo, cutoutMask] = bytes;
    const composed = await composeOnSetting(
      {
        setting: settingImage,
        markerMask,
        photo,
        cutoutMask,
        marker,
        canvas,
        choices,
      },
      { now: deps.now },
    );
    const { placement } = composed;
    record = {
      v: 1,
      composer: COMPOSER_ID,
      setting: {
        jobId: setting.jobId,
        model: setting.model,
        costMicros: job?.actualMicros ?? null,
      },
      cutout: { id: cutout.id, segmenter: cutout.segmenter, photoUrl },
      product: { hash: version?.hash ?? null, size },
      scene: marker.scene,
      canvas,
      placement: {
        centre: placement.centre,
        tiltDeg: placement.tiltDeg,
        productPx: placement.productPx,
        pxPerUnit: placement.pxPerUnit,
        photoScale: placement.photoScale,
        overhang: OVERHANG,
      },
      nudge: choices.nudge,
      front: choices.front,
      light: { mode: choices.light, gain: composed.gain },
      shadow: composed.shadow,
      residual: composed.residual,
      warnings: composed.warnings,
      mountedAt: new Date().toISOString(),
    };
    outputUrl = await storeComposite(
      store,
      composed.png,
      deps.storeLimitMs ?? STORE_LIMIT_MS,
    );
  } catch {
    throw new MountRefusal(MOUNT_FAILED);
  }

  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Project"
        WHERE "id" = ${projectId} AND "makerId" = ${maker.id}
        FOR UPDATE`;
      if (locked.length === 0) throw new MountRefusal("project not found");
      // lastMount orders by it: the database's clock, read after the lock
      // wait, not the transaction's start or the server's clock.
      const [{ at: createdAt }] = await tx.$queryRaw<{ at: Date }[]>`
        SELECT clock_timestamp() AS "at"`;
      const busy = await tx.generationJob.count({
        where: {
          makerId: maker.id,
          projectId,
          cardId,
          status: { in: ACTIVE_JOB_STATUSES },
        },
      });
      if (busy > 0) throw new MountRefusal(MOUNT_IN_QUEUE);
      await tx.productMount.create({
        data: {
          makerId: maker.id,
          projectId,
          cardId,
          settingJobId: setting.jobId,
          cutoutId: cutout.id,
          outputUrl,
          record,
          createdAt,
        },
      });
      const card = await tx.card.updateMany({
        where: { projectId, cardId },
        data: { outputs: [outputUrl], status: "done", vectorUrl: null },
      });
      if (card.count !== 1) throw new MountRefusal(MOUNT_FAILED);
    });
  } catch (error) {
    if (error instanceof MountRefusal) throw error;
    throw new MountRefusal(MOUNT_FAILED);
  }
  return { outputUrl };
}

const choicesOf = (record: MountRecord): MountChoices => ({
  nudge: record.nudge,
  front: record.front,
  light: record.light.mode,
});

// The frame's last mount, whatever its take shows now: what the panel's
// steps start from.
export async function lastMount(
  maker: MakerRef,
  projectId: string,
  cardId: string,
): Promise<{
  outputUrl: string;
  settingJobId: string;
  choices: MountChoices;
  record: MountRecord;
} | null> {
  assertDatabaseUrl();
  const row = await db.productMount.findFirst({
    where: { makerId: maker.id, projectId, cardId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { outputUrl: true, settingJobId: true, record: true },
  });
  const record = readMountRecord(row?.record);
  if (!row || !record) return null;
  return {
    outputUrl: row.outputUrl,
    settingJobId: row.settingJobId,
    choices: choicesOf(record),
    record,
  };
}
