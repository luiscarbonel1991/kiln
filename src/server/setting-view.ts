import type { ProviderNote } from "@/components/models/model-choice";
import { fromMicros } from "@/domain/generation-cost";
import { sizeOn } from "@/domain/image-size";
import { type Route, takeEstimate } from "@/domain/model-routing";
import {
  composedCardIds,
  settingCardId,
  settingFrames,
  slotCardId,
} from "@/domain/plan";
import { dimensionsLabel } from "@/domain/product";
import { readableFailure } from "@/domain/queue";
import type { SceneMarker } from "@/domain/scene-marker";
import { settingPlace } from "@/domain/setting-request";
import {
  type FrameCamera,
  type MountView,
  mountSection,
  type SettingButton,
} from "@/lib/mount-words";
import { providerBlock } from "@/lib/provider-block";
import { failureForReader } from "@/lib/provider-key-words";
import type { SceneQuote } from "@/lib/scene-offer";
import {
  type FrameCutout,
  type FrameSettingView,
  settingPanel,
  settingState,
} from "@/lib/setting-words";
import { providerMode } from "@/providers/mode";
import { currentCutout, cutoutsOn, modelReady } from "@/server/cutout-view";
import { settingQuotes } from "@/server/generation-queue";
import { busyCards, mountStands } from "@/server/generation-repository";
import type { MakerRef } from "@/server/maker-repository";
import {
  cameraOf,
  cameraStop,
  lastMount,
  mountRefusal,
  mountSize,
} from "@/server/mount-repository";
import { loadProjectBoard } from "@/server/project-repository";
import { latestSettingJobs, settingsEnded } from "@/server/setting-repository";

// The product photo's cut-out that counts (currentCutout), as the mount
// section reads it.
async function cutoutState(
  maker: MakerRef,
  productId: string,
  photoUrl: string,
): Promise<FrameCutout> {
  const current = await currentCutout(maker, productId, photoUrl);
  if (!current) return { state: "off", reason: null, fetchesModel: false };
  const { row } = current;
  return {
    state: row?.status ?? "none",
    reason: row?.status === "failed" ? (row.error ?? "other") : null,
    fetchesModel: !(await modelReady()),
  };
}

// The mount's refusal on a found marker, which is never "none".
function refusalOf(
  marker: SceneMarker,
  size: Parameters<typeof mountRefusal>[1],
): "size" | "angle" | "shape" | null {
  const refusal = mountRefusal(marker, size);
  return refusal === "none" ? null : refusal;
}

const quotedPrice = (quote: SceneQuote | undefined) =>
  quote && !("refusal" in quote)
    ? {
        typical: fromMicros(quote.typicalMicros),
        max: fromMicros(quote.maxMicros),
      }
    : null;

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
  // Before the settings themselves: one that ends in between leaves this page
  // with the older time, and its paid button is refused, never the reverse.
  const ended = await settingsEnded(maker, projectId);
  const jobs = await latestSettingJobs(maker, projectId);
  const size = dimensionsLabel(product.dimensions);
  const photo = product.source.kind === "photo";
  const photoUrl =
    product.source.kind === "photo" ? product.source.assetUrl : null;
  const refs = settingFrames(plan);
  const composedIds = new Set(composedCardIds(plan));
  const composed = refs.filter((r) =>
    composedIds.has(slotCardId(r.destinationId, r.slotKey)),
  );
  // The cut-out is read once for the project, and only when a frame has a
  // found marker to mount on or is composed, which starts with it. That
  // cut-outs are off is known without a read.
  const anyFound = [...jobs.values()].some(
    (j) => j.status === "done" && j.landed?.marker?.status === "found",
  );
  const [cutout, busy, quotes, stands] = await Promise.all([
    photoUrl && (anyFound || composed.length > 0 || !cutoutsOn())
      ? cutoutState(maker, product.id, photoUrl)
      : null,
    photoUrl && anyFound ? busyCards(maker, projectId) : new Set<string>(),
    settingQuotes(maker, loaded, composed),
    mountStands(maker, projectId, photoUrl && anyFound ? [...composedIds] : []),
  ]);
  const pinned = mountSize(product, loaded.version);
  const mode = providerMode() === "mock" ? "mock" : "live";
  const views: Record<string, FrameSettingView> = {};
  for (const ref of refs) {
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
    // The camera a new setting would be asked for, and the landed one's.
    const next = cameraStop(slot);
    const asked = state === "none" ? next : marker?.asked.camera;
    const camera = cameraOf(next);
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
      // On a composed frame, what the queue would reserve: it leaves out a
      // model its provider no longer lists, which this estimate does not.
      price: composedIds.has(frameId)
        ? quotedPrice(quotes[frameId])
        : takeEstimate(
            {
              ...card.model,
              aspect: slot?.aspect ?? card.model.aspect,
              size: "2k",
            },
            0,
            context.route,
          ),
      ended: ended[settingCardId(ref.destinationId, ref.slotKey)] ?? null,
      photo,
      cameraAbove: cameraOf(asked) === "down",
      nextAbove: camera === "down",
      oneK,
    });
    const refusal =
      state === "found" && marker ? refusalOf(marker, pinned) : null;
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
            refusal,
            camera,
            button: composedIds.has(frameId) ? "scene" : "setting",
            frameBusy: busy.has(frameId),
            outputs: card.outputs,
            approved: slot?.approvedOutput ?? null,
            making: stands[frameId] ?? null,
          })
        : null;
    views[frameId] = {
      ...panel,
      mount: mounting?.view ?? null,
      mountedTake: mounting?.take ?? null,
      asks: job?.asks ?? false,
      cutout,
      refusal,
      camera,
      failure,
      size,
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
  cutout: FrameCutout;
  size: string;
  productHref: string;
  refusal: "size" | "angle" | "shape" | null;
  camera: FrameCamera;
  button: SettingButton;
  frameBusy: boolean;
  outputs: string[];
  approved: string | null;
  making: MountView["making"];
}): Promise<{
  view: MountView | null;
  take: FrameSettingView["image"];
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
    camera: input.camera,
    button: input.button,
    frameBusy: input.frameBusy,
    take: !shown ? "none" : shown === input.approved ? "approved" : "take",
    mounted,
    last: last
      ? { choices: last.choices, warnings: last.record.warnings }
      : null,
    fill: input.marker.found?.fill ?? null,
    making: input.making,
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
