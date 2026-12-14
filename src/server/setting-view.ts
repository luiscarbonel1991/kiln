import type { ProviderNote } from "@/components/models/model-choice";
import { sizeOn } from "@/domain/image-size";
import { type Route, takeEstimate } from "@/domain/model-routing";
import { markerRefusal } from "@/domain/mount";
import { settingCardId, settingFrames, slotCardId } from "@/domain/plan";
import { dimensionsLabel } from "@/domain/product";
import { ACTIVE_JOB_STATUSES, readableFailure } from "@/domain/queue";
import { effectiveKnobs } from "@/domain/scene-knobs";
import type { SceneMarker } from "@/domain/scene-marker";
import { settingPlace } from "@/domain/setting-request";
import { db } from "@/lib/db";
import { type MountView, mountSection } from "@/lib/mount-words";
import { providerBlock } from "@/lib/provider-block";
import { failureForReader } from "@/lib/provider-key-words";
import {
  type FrameSettingView,
  settingPanel,
  settingState,
} from "@/lib/setting-words";
import { providerMode } from "@/providers/mode";
import { currentSegmenterId, cutoutMode } from "@/server/cutout/mode";
import { cutoutOf } from "@/server/cutout-repository";
import type { MakerRef } from "@/server/maker-repository";
import { lastMount, mountSize, sizeChanged } from "@/server/mount-repository";
import { loadProjectBoard } from "@/server/project-repository";
import { latestSettingJobs } from "@/server/setting-repository";

type CutoutState = Parameters<typeof mountSection>[0]["cutout"];

// The product photo's cut-out by the segmenter this Kiln runs, as the mount
// section reads it (productCutout's rule): one of another segmenter is none.
async function cutoutState(
  maker: MakerRef,
  productId: string,
  photoUrl: string,
): Promise<CutoutState> {
  const segmenter = currentSegmenterId();
  if (cutoutMode() === "off" || segmenter === null) {
    return { state: "off", reason: null };
  }
  const found = await cutoutOf(maker, productId, photoUrl);
  const row = found?.segmenter === segmenter ? found : null;
  return {
    state: row?.status ?? "none",
    reason: row?.status === "failed" ? (row.error ?? "other") : null,
  };
}

// Why a found marker cannot take this product's photo, in the mount's order:
// the size the setting was asked at, then the angle, then the shape.
function mountRefusal(
  marker: SceneMarker,
  size: { w: number; h: number; unit: string },
): "size" | "angle" | "shape" | null {
  if (sizeChanged(size, marker.asked.size)) return "size";
  const refusal = markerRefusal(marker);
  return refusal === "angle" || refusal === "shape" ? refusal : null;
}

// Camera stops that look down on the product.
const ABOVE = new Set(["above", "overhead"]);

// What the board page is handed about each frame's setting, keyed by the
// frame's card id: one entry per frame set in a place (on or off; the board
// hides an off one), none for a project with no product or of another
// studio. Its state, image, outline, sentences and price, in the reader's
// words; never its job, request, prompt or mask.
export async function frameSettings(
  maker: MakerRef,
  projectId: string,
  context: {
    notes: ProviderNote[];
    ask: string | null;
    route: Route | null;
  } = { notes: [], ask: null, route: null },
): Promise<Record<string, FrameSettingView>> {
  const loaded = await loadProjectBoard(maker, projectId);
  const plan = loaded?.board.plan;
  const product = loaded?.product;
  if (!loaded || !plan || !product) return {};
  const jobs = await latestSettingJobs(maker, projectId);
  const size = dimensionsLabel(product.dimensions);
  const photo = product.source.kind === "photo";
  const photoUrl =
    product.source.kind === "photo" ? product.source.assetUrl : null;
  // Read only when a frame has a found marker to mount on.
  const anyFound = [...jobs.values()].some(
    (j) => j.status === "done" && j.landed?.marker?.status === "found",
  );
  const [cutout, busy] =
    photoUrl && anyFound
      ? await Promise.all([
          cutoutState(maker, product.id, photoUrl),
          db.generationJob.findMany({
            where: {
              makerId: maker.id,
              projectId,
              status: { in: ACTIVE_JOB_STATUSES },
            },
            select: { cardId: true },
            distinct: ["cardId"],
          }),
        ])
      : [null, []];
  const busyCards = new Set(busy.map((j) => j.cardId));
  const pinned = mountSize(product, loaded.version);
  const mode = providerMode() === "mock" ? "mock" : "live";
  const views: Record<string, FrameSettingView> = {};
  for (const ref of settingFrames(plan)) {
    const frameId = slotCardId(ref.destinationId, ref.slotKey);
    const card = loaded.board.cards.find((c) => c.id === frameId);
    if (!card) continue;
    const slot = plan.destinations
      .find((d) => d.destinationId === ref.destinationId)
      ?.slots.find((s) => s.key === ref.slotKey);
    const job = jobs.get(settingCardId(ref.destinationId, ref.slotKey));
    const marker = job?.landed?.marker ?? null;
    const state = settingState(
      job ? { status: job.status, attempt: job.attempt } : null,
      job?.status === "done" ? marker : null,
    );
    const failure =
      state === "failed" && job?.error
        ? job.provider
          ? failureForReader(
              readableFailure(job.error),
              job.provider,
              context.ask,
            )
          : readableFailure(job.error)
        : null;
    // What the setting is asked to look like before one is made, and what
    // the landed one was asked.
    const camera =
      state === "none"
        ? slot?.knobs
          ? effectiveKnobs(slot.knobs, slot.tuned, undefined, slot.learned)
              .stops.camera
          : undefined
        : marker?.asked.camera;
    const oneK =
      sizeOn(
        { ...card.model, size: "2k" },
        slot?.aspect ?? card.model.aspect,
      ) === "1k";
    const panel = settingPanel({
      state,
      marker,
      url: job?.landed?.outputUrl ?? null,
      failure,
      // In every state: a frame whose provider cannot take a paid call is
      // offered no paid button (settingPanel drops it while one is on its way).
      blocked: providerBlock(
        context.notes,
        card.model.provider,
        mode,
        context.ask,
      ),
      size,
      place: settingPlace(plan, ref, product),
      owner: context.ask === null,
      price: takeEstimate(
        {
          ...card.model,
          aspect: slot?.aspect ?? card.model.aspect,
          size: "2k",
        },
        0,
        context.route,
      ),
      photo,
      cameraAbove: camera ? ABOVE.has(camera) : false,
      oneK,
    });
    const mounting =
      cutout && state === "found" && marker && job?.landed
        ? await mountView({
            maker,
            projectId,
            frameId,
            settingJobId: job.landed.jobId,
            marker,
            cutout,
            size,
            productHref: `/products/${product.id}`,
            refusal: mountRefusal(marker, pinned),
            frameBusy: busyCards.has(frameId),
            outputs: card.outputs,
            approved: slot?.approvedOutput ?? null,
          })
        : null;
    views[frameId] = {
      ...panel,
      mount: mounting?.view ?? null,
      mountedTake: mounting?.take ?? null,
    };
  }
  return views;
}

// A frame's mount section, on a found marker of a photo product, and the
// take it composed while that take is the frame's.
async function mountView(input: {
  maker: MakerRef;
  projectId: string;
  frameId: string;
  // The landed setting the section is about.
  settingJobId: string;
  marker: SceneMarker;
  cutout: CutoutState;
  size: string;
  productHref: string;
  refusal: "size" | "angle" | "shape" | null;
  frameBusy: boolean;
  outputs: string[];
  approved: string | null;
}): Promise<{
  view: MountView | null;
  take: { url: string; width: number; height: number } | null;
}> {
  // A mount made on an earlier setting says nothing of this one: a new
  // setting starts from zero.
  const found = await lastMount(input.maker, input.projectId, input.frameId);
  const last = found?.settingJobId === input.settingJobId ? found : null;
  const shown = input.outputs[0] ?? null;
  const mounted = last !== null && shown === last.outputUrl;
  const view = mountSection({
    photo: true,
    setting: "found",
    size: input.size,
    productHref: input.productHref,
    cutout: input.cutout,
    refusal: input.refusal,
    frameBusy: input.frameBusy,
    take: !shown ? "none" : shown === input.approved ? "approved" : "take",
    mounted,
    last: last
      ? { choices: last.choices, warnings: last.record.warnings }
      : null,
    fill: input.marker.found?.fill ?? null,
    attempt: null,
  });
  return {
    view,
    take:
      mounted && view?.state === "mounted"
        ? {
            url: last.outputUrl,
            width: last.record.canvas.width,
            height: last.record.canvas.height,
          }
        : null,
  };
}
