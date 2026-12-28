import { type SlotRef, settingFrames } from "@/domain/plan";
import { CUTOUTS_FULL, CUTOUTS_OFF } from "@/lib/cutout-words";
import { composedBar } from "@/lib/realism-words";
import { currentSegmenterId } from "@/server/cutout/mode";
import { queueCutout } from "@/server/cutout-repository";
import { ensureCutoutWorker } from "@/server/cutout-worker";
import type { MakerRef } from "@/server/maker-repository";
import { loadProjectBoard } from "@/server/project-repository";

// Asking for the cut-out of a product's saved photo, from the product's page
// and from a frame: a row in the queue and a wake for the loop, which cuts it
// out later. The photo's address is the stored product's and the segmenter is
// the one this Kiln runs. Free and local.

export type AskedCutout = { ok: true } | { error: string };

export async function askCutout(
  maker: MakerRef,
  productId: string,
): Promise<AskedCutout> {
  const segmenter = currentSegmenterId();
  if (!segmenter) return { error: CUTOUTS_OFF };
  const queued = await queueCutout(maker, productId, segmenter);
  if (!queued) return { error: "That product no longer exists." };
  if ("refused" in queued) {
    return {
      error:
        queued.refused === "full"
          ? CUTOUTS_FULL
          : "This product has no photo to cut out.",
    };
  }
  ensureCutoutWorker()?.wake();
  return { ok: true };
}

// The same, for the product of the project a frame belongs to: one set in a
// place, where the photo can be laid.
export async function askFrameCutout(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
): Promise<AskedCutout> {
  const loaded = await loadProjectBoard(maker, projectId);
  if (!loaded) return { error: "That project no longer exists." };
  const { plan } = loaded.board;
  const places = plan ? settingFrames(plan) : [];
  const bar = composedBar({
    place: places.some(
      (at) =>
        at.destinationId === ref.destinationId && at.slotKey === ref.slotKey,
    ),
    // Asked below, in the words of a cut-out.
    photo: true,
    cutouts: true,
  });
  if (bar) return { error: bar };
  if (!loaded.product) {
    return {
      error: "This project has no product, so there is no photo to cut out.",
    };
  }
  return askCutout(maker, loaded.product.id);
}
