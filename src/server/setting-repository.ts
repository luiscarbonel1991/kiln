import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { SettingGenerationRequest } from "@/domain/generation-request";
import { AnsweredModelId, ProviderId } from "@/domain/model-defaults";
import {
  SETTING_CARD_PREFIX,
  type SlotRef,
  settingCardId,
} from "@/domain/plan";
import type { JobStatus } from "@/domain/queue";
import { readSceneMarker, type SceneMarker } from "@/domain/scene-marker";
import { assertDatabaseUrl, db } from "@/lib/db";
import { fetchAsset, storeAsset } from "@/providers/asset-bytes";
import { isLockTrouble } from "@/server/lock-trouble";
import type { MakerRef } from "@/server/maker-repository";
import { holdProject, queueMount } from "@/server/mount-task-repository";
import { markSetting } from "@/server/setting-marker";

// A frame's settings, read under the studio that made them: the latest
// finished one (what the mount step builds on) and a free second look for
// its marker. Every query is scoped by the maker.

export interface FrameSetting {
  jobId: string;
  outputUrl: string;
  marker: SceneMarker | null;
  productHash: string | null;
  // The model that answered.
  model: { provider: ProviderId; model: string };
}

// Why a second look was refused, in the maker's words.
export class SettingRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingRefusal";
  }
}

const Answered = z.object({ answered: AnsweredModelId });

// The frame's latest finished setting with an image, of this studio's
// project; null when there is none (or the project is another studio's).
async function latestFinished(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
  client: Prisma.TransactionClient = db,
) {
  return client.generationJob.findFirst({
    where: {
      makerId: maker.id,
      projectId,
      cardId: settingCardId(ref.destinationId, ref.slotKey),
      status: "done",
      outputUrl: { not: null },
    },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    select: {
      id: true,
      cardId: true,
      batchId: true,
      mode: true,
      outputUrl: true,
      marker: true,
      productHash: true,
      request: true,
      usage: true,
    },
  });
}

export async function settingOf(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
  client?: Prisma.TransactionClient,
): Promise<FrameSetting | null> {
  assertDatabaseUrl();
  const job = await latestFinished(maker, projectId, ref, client);
  const request = SettingGenerationRequest.safeParse(job?.request);
  if (!job?.outputUrl || !request.success) return null;
  const answered = Answered.safeParse(job.usage);
  return {
    jobId: job.id,
    outputUrl: job.outputUrl,
    marker: readSceneMarker(job.marker),
    productHash: job.productHash,
    model: {
      provider: request.data.model.provider,
      model: answered.success
        ? answered.data.answered
        : request.data.model.model,
    },
  };
}

// A second look holds its studio's lock for as long as the fetch (30 s at
// most) and the marker step (20 s at most) take.
const LOOK_TIMEOUT_MS = 60_000;

// Look for the marker again on the frame's latest finished setting, and
// rewrite its record: free and local, no job and no call. Only a setting
// Kiln could not look at is looked at again, and a studio has one look
// running at a time: each pass decodes a large image and holds the
// process's event loop, so it is never left to a loop of clicks.
export async function recheckSetting(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
  deps: {
    fetchAsset?: typeof fetchAsset;
    storeAsset?: typeof storeAsset;
  } = {},
): Promise<SceneMarker> {
  assertDatabaseUrl();
  const project = await db.project.findFirst({
    where: { id: projectId, makerId: maker.id },
    select: { id: true },
  });
  if (!project) throw new SettingRefusal("project not found");
  return lookInTime(() =>
    db.$transaction(
      async (tx) => {
        // Held until the transaction ends; a second look of the same studio
        // meanwhile is refused at once rather than queued behind it.
        const [lock] = await tx.$queryRaw<{ got: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(
          hashtextextended(${`setting-look:${maker.id}`}, 0)) AS "got"`;
        if (!lock?.got) {
          throw new SettingRefusal(
            "Kiln is already looking at a setting; try again in a moment.",
          );
        }
        const job = await latestFinished(maker, projectId, ref, tx);
        const request = SettingGenerationRequest.safeParse(job?.request);
        if (!job?.outputUrl || !request.success) {
          throw new SettingRefusal("This frame has no setting to look at.");
        }
        // A record that no longer reads was not looked at, as the panel says.
        const status = readSceneMarker(job.marker)?.status ?? "unchecked";
        if (status !== "unchecked") {
          throw new SettingRefusal(
            "Kiln has already looked at this setting; make another one if it is not right.",
          );
        }
        let image: { bytes: Uint8Array; mime: string };
        try {
          const fetched = await (deps.fetchAsset ?? fetchAsset)(job.outputUrl);
          image = { bytes: new Uint8Array(fetched.bytes), mime: fetched.mime };
        } catch {
          throw new SettingRefusal("That setting could not be fetched.");
        }
        const marker = await markSetting(request.data.marker, image, {
          storeAsset: deps.storeAsset ?? storeAsset,
        });
        // A setting that asked for its mount and had no marker to mount on
        // has one now: it waits as if it had landed with it. The project is
        // held from here, never while the picture is fetched and read.
        const held =
          request.data.mount === true &&
          marker.status === "found" &&
          (await holdProject(tx, { projectId, makerId: maker.id }));
        const kept = await tx.generationJob.updateMany({
          where: { id: job.id, makerId: maker.id },
          data: { marker },
        });
        if (held && kept.count === 1) {
          await queueMount(tx, { ...job, makerId: maker.id, projectId });
        }
        return marker;
      },
      { timeout: LOOK_TIMEOUT_MS },
    ),
  );
}

// A look whose transaction ran past its time ("Transaction already closed"),
// could not start in time or met another one on the project's row wrote
// nothing, and is refused in the maker's words, never a raw error.
async function lookInTime<T>(look: () => Promise<T>): Promise<T> {
  try {
    return await look();
  } catch (error) {
    const unfinished =
      isLockTrouble(error) ||
      (error instanceof Error &&
        error.message.includes("Transaction already closed"));
    if (unfinished) {
      throw new SettingRefusal(
        "Kiln could not finish looking; try again in a moment.",
      );
    }
    throw error;
  }
}

// When each frame's latest setting ended, landed or failed, by the setting's
// card id. One canceled never went out: it cost nothing and is not counted.
// A page hands it back with its paid button, and it is compared as it was
// given (the column keeps milliseconds, as the text does).
export async function settingsEnded(
  maker: MakerRef,
  projectId: string,
  client: Prisma.TransactionClient = db,
): Promise<Record<string, string>> {
  const rows = await client.$queryRaw<{ cardId: string; ended: Date }[]>`
    SELECT "cardId", MAX("finishedAt") AS "ended"
    FROM "GenerationJob"
    WHERE "projectId" = ${projectId} AND "makerId" = ${maker.id}
      AND "cardId" LIKE ${`${SETTING_CARD_PREFIX}%`}
      AND "status" IN ('done', 'failed') AND "finishedAt" IS NOT NULL
    GROUP BY "cardId"`;
  return Object.fromEntries(rows.map((r) => [r.cardId, r.ended.toISOString()]));
}

// Each frame's latest setting job (whatever its state), with its latest
// finished one, keyed by the setting's card id: what the board shows.
export interface SettingJobRow {
  status: JobStatus;
  attempt: number;
  error: string | null;
  provider: ProviderId | null;
  // It asks for its mount when it lands.
  asks: boolean;
  // The latest finished setting with an image, which may be older: the one
  // a mount is made on.
  landed: {
    jobId: string;
    outputUrl: string;
    marker: SceneMarker | null;
  } | null;
}

export async function latestSettingJobs(
  maker: MakerRef,
  projectId: string,
): Promise<Map<string, SettingJobRow>> {
  assertDatabaseUrl();
  const prefix = `${SETTING_CARD_PREFIX}%`;
  const [latest, landed] = await Promise.all([
    db.$queryRaw<
      {
        cardId: string;
        status: JobStatus;
        attempt: number;
        error: string | null;
        provider: string | null;
        asks: boolean | null;
      }[]
    >`
      SELECT DISTINCT ON ("cardId") "cardId", "status", "attempt", "error",
             "request" #>> '{model,provider}' AS "provider",
             ("request" ->> 'mount') = 'true' AS "asks"
      FROM "GenerationJob"
      WHERE "projectId" = ${projectId} AND "makerId" = ${maker.id}
        AND "batchId" IS NOT NULL AND "cardId" LIKE ${prefix}
      ORDER BY "cardId", "createdAt" DESC`,
    db.$queryRaw<
      { id: string; cardId: string; outputUrl: string; marker: unknown }[]
    >`
      SELECT DISTINCT ON ("cardId") "id", "cardId", "outputUrl", "marker"
      FROM "GenerationJob"
      WHERE "projectId" = ${projectId} AND "makerId" = ${maker.id}
        AND "cardId" LIKE ${prefix} AND "status" = 'done'
        AND "outputUrl" IS NOT NULL
      ORDER BY "cardId", "finishedAt" DESC NULLS LAST, "createdAt" DESC`,
  ]);
  const done = new Map(landed.map((j) => [j.cardId, j]));
  return new Map(
    latest.map((j) => {
      const last = done.get(j.cardId);
      const provider = ProviderId.safeParse(j.provider);
      return [
        j.cardId,
        {
          status: j.status,
          attempt: j.attempt,
          error: j.error,
          provider: provider.success ? provider.data : null,
          asks: j.asks === true,
          landed: last
            ? {
                jobId: last.id,
                outputUrl: last.outputUrl,
                marker: readSceneMarker(last.marker),
              }
            : null,
        },
      ];
    }),
  );
}
