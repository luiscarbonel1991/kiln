import {
  type ProjectPlan,
  type Realism,
  type SlotRef,
  SlotRefusal,
  takesPlace,
  withProjectRealism,
  withSlotRealism,
} from "@/domain/plan";
import { composedBar } from "@/lib/realism-words";
import { cutoutsOn } from "@/server/cutout-view";
import type { MakerRef } from "@/server/maker-repository";
import { changePlan, loadProjectBoard } from "@/server/project-repository";

const inPlace = (plan: ProjectPlan, ref: SlotRef): boolean =>
  plan.destinations.some(
    (d) =>
      d.destinationId === ref.destinationId &&
      d.slots.some((s) => s.key === ref.slotKey && takesPlace(s)),
  );

// Set a frame to Composed or Generated, or every frame without its own choice
// (everywhere), free: it changes the plan and nothing else, in any state of
// the frame, and is about its next take. Refused, in words the board shows,
// for a frame that has no such choice and for Composed where it cannot be
// made. The product and the cut-outs are read before the plan's lock: a
// product that stops being made from a photo in between leaves a frame that
// waits and says so, never one that is paid for.
export async function setFrameRealism(
  maker: MakerRef,
  input: SlotRef & {
    projectId: string;
    realism: Realism;
    everywhere: boolean;
  },
): Promise<void> {
  const { projectId, destinationId, slotKey, realism, everywhere } = input;
  const ref = { destinationId, slotKey };
  const loaded = await loadProjectBoard(maker, projectId);
  if (!loaded) throw new SlotRefusal("missing", "project not found");
  const photo = loaded.product?.source.kind === "photo";
  const cutouts = cutoutsOn();
  const turn = everywhere ? withProjectRealism : withSlotRealism;
  await changePlan(maker, projectId, (plan) => {
    const next = turn(plan, ref, realism);
    const bar =
      realism === "composed"
        ? composedBar({ place: inPlace(plan, ref), photo, cutouts })
        : null;
    if (bar) throw new SlotRefusal("refused", bar);
    return next;
  });
}
