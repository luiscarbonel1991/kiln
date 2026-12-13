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
import type { MakerRef } from "@/server/maker-repository";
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
) {
  return db.generationJob.findFirst({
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
): Promise<FrameSetting | null> {
  assertDatabaseUrl();
  const job = await latestFinished(maker, projectId, ref);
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

// Look for the marker again on the frame's latest finished setting, and
// rewrite its record: free and local, no job and no call.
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
  const job = await latestFinished(maker, projectId, ref);
  const request = SettingGenerationRequest.safeParse(job?.request);
  if (!job?.outputUrl || !request.success) {
    throw new SettingRefusal("This frame has no setting to look at.");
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
  await db.generationJob.updateMany({
    where: { id: job.id, makerId: maker.id },
    data: { marker },
  });
  return marker;
}

// Each frame's latest setting job (whatever its state), with its latest
// finished one, keyed by the setting's card id: what the board shows.
export interface SettingJobRow {
  status: JobStatus;
  attempt: number;
  error: string | null;
  provider: ProviderId | null;
  // The latest finished setting with an image, which may be older.
  landed: { outputUrl: string; marker: SceneMarker | null } | null;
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
      }[]
    >`
      SELECT DISTINCT ON ("cardId") "cardId", "status", "attempt", "error",
             "request" #>> '{model,provider}' AS "provider"
      FROM "GenerationJob"
      WHERE "projectId" = ${projectId} AND "makerId" = ${maker.id}
        AND "batchId" IS NOT NULL AND "cardId" LIKE ${prefix}
      ORDER BY "cardId", "createdAt" DESC`,
    db.$queryRaw<{ cardId: string; outputUrl: string; marker: unknown }[]>`
      SELECT DISTINCT ON ("cardId") "cardId", "outputUrl", "marker"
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
          landed: last
            ? {
                outputUrl: last.outputUrl,
                marker: readSceneMarker(last.marker),
              }
            : null,
        },
      ];
    }),
  );
}
