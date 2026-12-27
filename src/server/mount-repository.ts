import type { Prisma } from "@prisma/client";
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
import { CUT_OUT_FIRST, CUTOUTS_OFF } from "@/lib/cutout-words";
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
import { takeMountGuard } from "@/server/mount-guards";
import { loadProjectBoard } from "@/server/project-repository";
import { type FrameSetting, settingOf } from "@/server/setting-repository";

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
  // Taken before the first await, given back in `finally`.
  const release = takeMountGuard(maker.id);
  if (release === "studio") throw new MountRefusal(MOUNT_STUDIO_BUSY);
  if (release === "server") throw new MountRefusal(MOUNT_SERVER_BUSY);
  try {
    const ready = await prepare(maker, projectId, ref);
    let take: ComposedTake;
    try {
      take = await composeTake(ready, choices, deps);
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
        if (await inQueue(maker, ready, tx)) {
          throw new MountRefusal(MOUNT_IN_QUEUE);
        }
        await writeTake(maker, ready, take, tx);
      });
    } catch (error) {
      if (error instanceof MountRefusal) throw error;
      throw new MountRefusal(MOUNT_FAILED);
    }
    return { outputUrl: take.outputUrl };
  } finally {
    release();
  }
}

// What a mount lays on what, read under the maker before anything is fetched.
interface ReadyMount {
  projectId: string;
  cardId: string;
  setting: FrameSetting;
  // What the setting cost, as its job recorded it.
  settingMicros: number | null;
  marker: SceneMarker;
  found: NonNullable<SceneMarker["found"]>;
  cutout: { id: string; segmenter: string; maskUrl: string };
  photoUrl: string;
  product: { hash: string | null; size: ReturnType<typeof mountSize> };
  canvas: { width: number; height: number };
}

// A take of this frame is in the queue: the mount would be written over it,
// or it over the mount.
async function inQueue(
  maker: MakerRef,
  frame: { projectId: string; cardId: string },
  client: Prisma.TransactionClient = db,
): Promise<boolean> {
  const active = await client.generationJob.count({
    where: {
      makerId: maker.id,
      projectId: frame.projectId,
      cardId: frame.cardId,
      status: { in: ACTIVE_JOB_STATUSES },
    },
  });
  return active > 0;
}

// Reads the frame, its product, cut-out and setting, or refuses in the
// maker's words.
async function prepare(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
): Promise<ReadyMount> {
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
    throw new MountRefusal(CUT_OUT_FIRST);
  }
  const cardId = slotCardId(ref.destinationId, ref.slotKey);
  if (await inQueue(maker, { projectId, cardId })) {
    throw new MountRefusal(MOUNT_IN_QUEUE);
  }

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
  return {
    projectId,
    cardId,
    setting,
    settingMicros: job?.actualMicros ?? null,
    marker,
    found,
    cutout: {
      id: cutout.id,
      segmenter: cutout.segmenter,
      maskUrl: cutout.maskUrl,
    },
    photoUrl,
    product: { hash: version?.hash ?? null, size },
    canvas: targetSize(slot?.aspect, destination ?? { formats: [] }),
  };
}

interface ComposedTake {
  outputUrl: string;
  record: MountRecord;
}

// The fetches and the pixel work, holding nothing, up to the stored take.
async function composeTake(
  ready: ReadyMount,
  sent: MountChoices,
  deps: MountDeps,
): Promise<ComposedTake> {
  const { setting, marker, found, cutout, photoUrl, product, canvas } = ready;
  // Nothing covers a marker the setting shows whole, so "keep what covers"
  // is not offered there; sent anyway, it mounts as nothing in front.
  const choices: MountChoices =
    sent.front === "covering" && found.fill >= COVERING_FILL_BELOW
      ? { ...sent, front: "nothing" }
      : sent;
  const fetch = deps.fetchAsset ?? fetchAsset;
  // One after the other: each is bounded (30 s) and a slow store is not
  // asked for four files at once.
  const bytes: Uint8Array[] = [];
  for (const url of [
    setting.outputUrl,
    found.maskUrl,
    photoUrl,
    cutout.maskUrl,
  ]) {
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
  const record: MountRecord = {
    v: 1,
    composer: COMPOSER_ID,
    setting: {
      jobId: setting.jobId,
      model: setting.model,
      costMicros: ready.settingMicros,
    },
    cutout: { id: cutout.id, segmenter: cutout.segmenter, photoUrl },
    product,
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
  const outputUrl = await storeComposite(
    deps.storeAsset ?? storeAsset,
    composed.png,
    deps.storeLimitMs ?? STORE_LIMIT_MS,
  );
  return { outputUrl, record };
}

// Puts a composed take on its card, with its record. The caller holds the
// project's row and has checked that the frame may take it.
async function writeTake(
  maker: MakerRef,
  ready: ReadyMount,
  take: ComposedTake,
  tx: Prisma.TransactionClient,
): Promise<void> {
  const { projectId, cardId } = ready;
  // lastMount orders by it: the database's clock, read after the lock wait,
  // not the transaction's start or the server's clock.
  const [{ at: createdAt }] = await tx.$queryRaw<{ at: Date }[]>`
    SELECT clock_timestamp() AS "at"`;
  await tx.productMount.create({
    data: {
      makerId: maker.id,
      projectId,
      cardId,
      settingJobId: ready.setting.jobId,
      cutoutId: ready.cutout.id,
      outputUrl: take.outputUrl,
      record: take.record,
      createdAt,
    },
  });
  const card = await tx.card.updateMany({
    where: { project: { makerId: maker.id }, projectId, cardId },
    data: { outputs: [take.outputUrl], status: "done", vectorUrl: null },
  });
  if (card.count !== 1) throw new MountRefusal(MOUNT_FAILED);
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
