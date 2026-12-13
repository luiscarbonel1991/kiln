import type { ProviderNote } from "@/components/models/model-choice";
import { type Route, takeEstimate } from "@/domain/model-routing";
import { settingCardId, settingFrames, slotCardId } from "@/domain/plan";
import { dimensionsLabel } from "@/domain/product";
import { readableFailure } from "@/domain/queue";
import { settingPlace } from "@/domain/setting-request";
import { providerBlock } from "@/lib/provider-block";
import { failureForReader } from "@/lib/provider-key-words";
import {
  type FrameSettingView,
  settingPanel,
  settingState,
} from "@/lib/setting-words";
import { providerMode } from "@/providers/mode";
import type { MakerRef } from "@/server/maker-repository";
import { loadProjectBoard } from "@/server/project-repository";
import { latestSettingJobs } from "@/server/setting-repository";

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
    views[frameId] = settingPanel({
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
    });
  }
  return views;
}
