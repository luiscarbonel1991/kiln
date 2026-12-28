import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  COMPOSER_ID,
  COVERING_FILL_BELOW,
  FIRST_CHOICES,
  type MountChoices,
  type MountRecord,
  markerRefusal,
  OVERHANG,
  readMountRecord,
} from "@/domain/mount";
import {
  frameRealism,
  type PlanSlot,
  parseSlotCardId,
  type Realism,
  type SlotRef,
  settingRefusal,
  slotCardId,
} from "@/domain/plan";
import { type Dimensions, Unit } from "@/domain/product";
import { ACTIVE_JOB_STATUSES } from "@/domain/queue";
import { effectiveKnobs } from "@/domain/scene-knobs";
import type { SceneMarker } from "@/domain/scene-marker";
import { CUT_OUT_FIRST, CUTOUTS_OFF } from "@/lib/cutout-words";
import { assertDatabaseUrl, db } from "@/lib/db";
import {
  type FrameCamera,
  MOUNT_FAILED,
  MOUNT_IN_QUEUE,
  MOUNT_SERVER_BUSY,
  MOUNT_STUDIO_BUSY,
  mountRefusalWords,
} from "@/lib/mount-words";
import { DESTINATIONS } from "@/lib/recipes";
import { fetchAsset, storeAsset } from "@/providers/asset-bytes";
import { currentCutout } from "@/server/cutout-view";
import { targetSize } from "@/server/deliver/frames";
import type { MakerRef } from "@/server/maker-repository";
import { composeOnSetting } from "@/server/mount/compose";
import { takeMountGuard } from "@/server/mount-guards";
import { mountSkip } from "@/server/mount-skip";
import {
  type ClaimedMount,
  closeMount,
  type MountSkip,
  skipMount,
} from "@/server/mount-task-repository";
import { loadProjectBoard } from "@/server/project-repository";
import { type FrameSetting, settingOf } from "@/server/setting-repository";

// The product's own photo laid on the frame's latest setting, written as the
// frame's take: for a person who asks, and for a setting that asked for it
// when it was bought. Free and local: no job, no key, no spend. Everything is
// read under the maker before anything is fetched; the fetches and the pixel
// work hold no transaction; only the final write locks the project's row.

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

// The camera a frame's next setting would be asked for, as it is now.
export const cameraStop = (slot: PlanSlot | undefined) =>
  slot?.knobs
    ? effectiveKnobs(slot.knobs, slot.tuned, undefined, slot.learned).stops
        .camera
    : undefined;

// Whether a camera stop looks down on the product.
export const cameraOf = (stop: string | null | undefined): FrameCamera =>
  stop === "above" || stop === "overhead" ? "down" : "level";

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
  signal?: AbortSignal,
): Promise<string> {
  let last: unknown;
  for (let i = 0; i < STORE_ATTEMPTS; i++) {
    signal?.throwIfAborted();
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
    const ready = orRefuse(await readFrame(maker, projectId, ref));
    let take: ComposedTake;
    try {
      take = await composeTake(ready, choices, deps);
    } catch {
      throw new MountRefusal(MOUNT_FAILED);
    }
    try {
      await db.$transaction(async (tx) => {
        if (!(await lockProject(maker, projectId, tx))) {
          throw new MountRefusal("project not found");
        }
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

// How a mount Kiln owed ended. "lost": the row is another claim's, or went
// with its project, and nothing was written.
export type MountOutcome =
  | { kind: "mounted"; outputUrl: string }
  | { kind: "skipped"; code: MountSkip }
  | { kind: "lost" };

class MountLost extends Error {}

// Kiln's own mount, on a setting that asked for one: the same take a click
// makes, with the first choices, for review as any other. It gives way to
// whatever the maker did meanwhile, asked before anything is fetched and
// again under the project's lock, right before the take is written; the row
// ends in that same transaction, so a claim that was lost writes nothing.
// What throws is the caller's to try again, with the row still held. The
// studio's place (mount-guards) is the caller's to take.
export async function mountWaitingSetting(
  maker: MakerRef,
  task: ClaimedMount,
  deps: MountDeps & { signal?: AbortSignal } = {},
): Promise<MountOutcome> {
  assertDatabaseUrl();
  const skipped = async (code: MountSkip): Promise<MountOutcome> =>
    (await skipMount(task.id, task.leaseToken, code))
      ? { kind: "skipped", code }
      : { kind: "lost" };

  const ref = parseSlotCardId(task.cardId);
  if (!ref) return skipped("off");
  const frame = await readFrame(maker, task.projectId, ref);
  if (!frame) return { kind: "lost" };
  const before = await skipOf(maker, task, frame);
  if (before) return skipped(before);
  // With nothing to skip for, only a marker that no longer reads is left.
  const { ready } = frame;
  if (!ready) return skipped("refused");

  const take = await composeTake(ready, FIRST_CHOICES, deps);
  deps.signal?.throwIfAborted();
  try {
    const changed = await db.$transaction(async (tx) => {
      if (!(await lockProject(maker, task.projectId, tx)))
        throw new MountLost();
      const now = await readFrame(maker, task.projectId, ref, tx);
      if (!now) throw new MountLost();
      const code = await skipOf(maker, task, now, tx);
      if (code) return code;
      await writeTake(maker, ready, take, tx);
      if (!(await closeMount(tx, task.id, task.leaseToken))) {
        throw new MountLost();
      }
      return null;
    });
    if (changed) return skipped(changed);
  } catch (error) {
    if (error instanceof MountLost) return { kind: "lost" };
    throw error;
  }
  return { kind: "mounted", outputUrl: take.outputUrl };
}

async function skipOf(
  maker: MakerRef,
  task: ClaimedMount,
  frame: FrameNow,
  client: Prisma.TransactionClient = db,
): Promise<MountSkip | null> {
  const mounts = await client.productMount.count({
    where: {
      makerId: maker.id,
      projectId: task.projectId,
      settingJobId: task.settingJobId,
    },
  });
  return mountSkip({
    off: frame.off,
    realism: frame.realism,
    settingJobId: task.settingJobId,
    latestSettingId: frame.setting?.jobId ?? null,
    mounted: mounts > 0,
    approved: frame.approved,
    cutoutDone: frame.cutoutDone,
    refusal: frame.refusal === "none" ? null : frame.refusal,
    busy: frame.busy,
  });
}

// Held until the take is written: approvals, the dial and deliveries take it
// too. false = gone, or another studio's.
async function lockProject(
  maker: MakerRef,
  projectId: string,
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Project"
    WHERE "id" = ${projectId} AND "makerId" = ${maker.id}
    FOR UPDATE`;
  return locked.length === 1;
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

// The frame as the board has it now, with what a mount needs: facts alone.
// A click turns them into its refusals (orRefuse), Kiln's own mount into a
// reason to leave the frame as it is (skipOf).
interface FrameNow {
  // Switched off, or no longer in the plan.
  off: boolean;
  realism: Realism | null;
  // Why the frame has no setting of its own, in the maker's words.
  settingBar: string | null;
  // The product is made from a photo.
  photo: boolean;
  // This Kiln cuts photos out.
  cutouts: boolean;
  cutoutDone: boolean;
  // The latest finished one.
  setting: FrameSetting | null;
  // Why its marker cannot take the photo ("none": there is no marker).
  refusal: ReturnType<typeof mountRefusal>;
  // Where the frame's camera is now, whatever the setting was asked for with.
  camera: FrameCamera;
  // The take on show is approved or delivered.
  approved: boolean;
  busy: boolean;
  // All a mount lays on what, once it is all there, whatever refuses it.
  ready: ReadyMount | null;
}

// null = no such project in this studio.
async function readFrame(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
  client: Prisma.TransactionClient = db,
): Promise<FrameNow | null> {
  const loaded = await loadProjectBoard(maker, projectId, client);
  if (!loaded) return null;
  const { board, product, version } = loaded;
  const { plan } = board;
  const slot = plan?.destinations
    .find((d) => d.destinationId === ref.destinationId)
    ?.slots.find((s) => s.key === ref.slotKey);
  const cardId = slotCardId(ref.destinationId, ref.slotKey);
  const shown = board.cards.find((c) => c.id === cardId)?.outputs[0];
  const photoUrl =
    product?.source.kind === "photo" ? product.source.assetUrl : null;
  const current =
    product && photoUrl
      ? await currentCutout(maker, product.id, photoUrl, client)
      : null;
  const cutout =
    current?.row?.status === "done" && current.row.maskUrl
      ? {
          id: current.row.id,
          segmenter: current.row.segmenter,
          maskUrl: current.row.maskUrl,
        }
      : null;
  const setting = await settingOf(maker, projectId, ref, client);
  const marker = setting?.marker ?? null;
  const found = marker?.status === "found" ? marker.found : undefined;
  const size = product ? mountSize(product, version) : null;
  const job = setting
    ? await client.generationJob.findFirst({
        where: { id: setting.jobId, makerId: maker.id },
        select: { actualMicros: true },
      })
    : null;
  const destination = DESTINATIONS.find((d) => d.id === ref.destinationId);
  return {
    off: !slot || slot.off === true,
    realism: plan && slot ? frameRealism(plan, slot) : null,
    settingBar: plan
      ? settingRefusal(plan, ref)
      : "Only a frame set in a place has a setting of its own.",
    photo: photoUrl !== null,
    cutouts: current !== null,
    cutoutDone: cutout !== null,
    setting,
    refusal: marker && found && size ? mountRefusal(marker, size) : "none",
    camera: cameraOf(cameraStop(slot)),
    approved: shown !== undefined && shown === slot?.approvedOutput,
    busy: await inQueue(maker, { projectId, cardId }, client),
    ready:
      setting && marker && found && cutout && photoUrl && size
        ? {
            projectId,
            cardId,
            setting,
            settingMicros: job?.actualMicros ?? null,
            marker,
            found,
            cutout,
            photoUrl,
            product: { hash: version?.hash ?? null, size },
            canvas: targetSize(slot?.aspect, destination ?? { formats: [] }),
          }
        : null,
  };
}

// A click's refusals, in the maker's words: the first that holds.
function orRefuse(frame: FrameNow | null): ReadyMount {
  if (!frame) throw new MountRefusal("project not found");
  if (!frame.photo) {
    throw new MountRefusal("Only a product made from a photo can be mounted.");
  }
  if (frame.settingBar) throw new MountRefusal(frame.settingBar);
  if (!frame.cutouts) throw new MountRefusal(CUTOUTS_OFF);
  if (!frame.setting) {
    throw new MountRefusal("This frame has no setting to mount on.");
  }
  const button = frame.realism === "composed" ? "scene" : "setting";
  if (frame.refusal === "none") {
    throw new MountRefusal(
      `Kiln has no marker to mount on: make another ${button}.`,
    );
  }
  const { ready } = frame;
  if (!ready) throw new MountRefusal(CUT_OUT_FIRST);
  if (frame.busy) throw new MountRefusal(MOUNT_IN_QUEUE);
  if (frame.refusal) {
    const asked = ready.marker.asked.size;
    throw new MountRefusal(
      mountRefusalWords(
        frame.refusal,
        `${asked.w} x ${asked.h} ${asked.unit}`,
        frame.camera,
        button,
      ),
    );
  }
  return ready;
}

interface ComposedTake {
  outputUrl: string;
  record: MountRecord;
}

// The fetches and the pixel work, holding nothing, up to the stored take. Told
// to stop, it does between two pieces: at most the one in hand is finished.
async function composeTake(
  ready: ReadyMount,
  sent: MountChoices,
  deps: MountDeps & { signal?: AbortSignal },
): Promise<ComposedTake> {
  const { signal } = deps;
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
    signal?.throwIfAborted();
    bytes.push(new Uint8Array((await fetch(url)).bytes));
  }
  signal?.throwIfAborted();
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
    signal,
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
