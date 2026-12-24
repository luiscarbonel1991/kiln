import type { ProjectPlan, SlotRef } from "@/domain/plan";
import {
  relooks,
  retunes,
  type SceneChange,
  withSceneChange,
} from "@/lib/scene-change";
import type { MakerRef } from "@/server/maker-repository";
import { relookSlot, retuneSlot } from "@/server/slot-tuning";

// Make a free change to one scene (tune_frame, and the chat's Apply), in one
// write through what the board's own controls use: a part the scene does not
// offer leaves the rest undone too. Null when the change names nothing.
export async function changeScene(
  maker: MakerRef,
  projectId: string,
  ref: SlotRef,
  change: SceneChange,
) {
  const { colour, style } = change;
  const tune = (plan: ProjectPlan) => withSceneChange(plan, ref, change);
  if (relooks(change)) {
    const look = {
      ...(colour !== undefined ? { colour } : {}),
      ...(style !== undefined ? { style } : {}),
    };
    return relookSlot(maker, projectId, ref, look, tune);
  }
  return retunes(change) ? retuneSlot(maker, projectId, ref, tune) : null;
}
