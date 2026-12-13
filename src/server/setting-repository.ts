import { z } from "zod";
import { SettingGenerationRequest } from "@/domain/generation-request";
import { AnsweredModelId, type ProviderId } from "@/domain/model-defaults";
import { type SlotRef, settingCardId } from "@/domain/plan";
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
