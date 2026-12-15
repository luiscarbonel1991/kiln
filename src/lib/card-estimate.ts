import { destinationImageSize } from "@/domain/image-size";
import {
  NO_TAKE_ROUTES,
  type TakeRoutes,
  takeEstimate,
  videoTakeEstimate,
} from "@/domain/model-routing";
import { parseSlotCardId } from "@/domain/plan";
import { snapSeconds, videoSecondsFor } from "@/domain/video";
import { CATALOG } from "@/lib/recipes";
import type { StudioCard } from "@/store/project";

export interface CardEstimate {
  typical: number;
  max: number;
}

// What one generation of a studio card costs: an image at its aspect and
// quality, a video at the length its model renders; its max the dearest model
// of its route it may run on. null when its model has no pinned price.
// A planned project's frame goes through the queue, which asks for it at its
// destination's size (2K for Etsy) and adds the look at the scene when the
// maker has it on; it is priced the same here, or the queue refuses the price
// the button showed.
export function cardEstimate(
  card: Pick<StudioCard, "type" | "model" | "references" | "video"> & {
    id?: string;
  },
  routes: TakeRoutes = NO_TAKE_ROUTES,
  options: { planned?: boolean } = {},
): CardEstimate | null {
  if (card.type === "video") {
    const usd = videoTakeEstimate(
      card.model,
      snapSeconds(
        card.video?.durationSec,
        videoSecondsFor(undefined, card.model),
      ),
      routes.video,
    );
    return usd === null ? null : { typical: usd, max: usd };
  }
  if (!options.planned) {
    return takeEstimate(card.model, card.references.length, routes.final);
  }
  return takeEstimate(
    { ...card.model, size: plannedFrameSize(card.id, card.model.aspect) },
    card.references.length,
    routes.final,
    routes.look,
  );
}

// The size the queue asks a planned frame at: its destination's, 1K for a card
// that is not a destination's frame.
export function plannedFrameSize(
  cardId: string | undefined,
  aspect: string | undefined,
) {
  const ref = cardId ? parseSlotCardId(cardId) : null;
  return destinationImageSize(
    aspect,
    CATALOG.destinations.find((d) => d.id === ref?.destinationId),
  );
}

// Several cards at once: null when any has no pinned price.
export function sumEstimates(
  estimates: (CardEstimate | null)[],
): CardEstimate | null {
  if (estimates.some((e) => e === null)) return null;
  const sum = (pick: (e: CardEstimate) => number) =>
    Math.round(estimates.reduce((t, e) => t + (e ? pick(e) : 0), 0) * 100) /
    100;
  return { typical: sum((e) => e.typical), max: sum((e) => e.max) };
}

// "≈ $0.05–0.06", or one price when the range is a point (a video).
export function estimateHint(estimate: CardEstimate): string {
  return estimate.typical === estimate.max
    ? `$${estimate.max.toFixed(2)}`
    : `≈ $${estimate.typical.toFixed(2)}–${estimate.max.toFixed(2)}`;
}
