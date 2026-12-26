import {
  frameRealism,
  type PlanSlot,
  type ProjectPlan,
  projectRealism,
  type Realism,
  type SlotView,
  takesPlace,
} from "@/domain/plan";
import { CUTOUTS_OFF } from "@/lib/cutout-words";
import { type SettingState, settingOnItsWay } from "@/lib/setting-words";

// What the board says of a frame's realism, Composed or Generated.

export const REALISM_LABEL: Record<Realism, string> = {
  composed: "Composed",
  generated: "Generated",
};
const MEANS: Record<Realism, string> = {
  composed:
    "Your own photo on a generated scene. Best for a flat piece photographed from the front; a see-through or deep one may not look right.",
  generated:
    "The model draws your product. Small details can differ from the real one.",
};
const NEXT_TAKE = "This is for the next take.";

const NO_PLACE =
  "Composed is only for frames that show your product in a place; the model draws this one.";
export const NO_PHOTO =
  "Composed needs a product made from a photo; this one has none.";

// Why a frame cannot be set to Composed, or null when it can: the frame's own
// reason first, then the product's, then this Kiln's. The board and the
// server ask the same.
export function composedBar(can: {
  // The frame is set in a place (takesPlace).
  place: boolean;
  // The product is made from a photo.
  photo: boolean;
  // This Kiln cuts photos out.
  cutouts: boolean;
}): string | null {
  if (!can.place) return NO_PLACE;
  if (!can.photo) return NO_PHOTO;
  return can.cutouts ? null : CUTOUTS_OFF;
}

export interface RealismDial {
  value: Realism;
  // Composed can be picked; when it cannot, the line says why.
  composable: boolean;
  line: string;
  // Said while a take or a setting is made, or a take made the other way is on
  // show: the choice does not change either.
  next: string | null;
  // The frame's own choice is not the project's.
  own: string | null;
}

const TAKEN: SlotView["state"][] = ["to-review", "approved", "delivered"];
// Whether a take is being made.
const making = (view: SlotView) =>
  view.inBatch === true ||
  view.state === "generating" ||
  view.state === "retrying";

// A frame's Realism row, or null for a frame with nothing to choose.
export function realismDial(input: {
  plan: ProjectPlan;
  slot: PlanSlot;
  photo: boolean;
  cutouts: boolean;
  view: SlotView;
  // The frame's setting; null when it has none to speak of.
  setting: SettingState | null;
  // How the take on show was made; unknown says the choice is for the next.
  made?: Realism;
}): RealismDial | null {
  const { plan, slot, view, setting } = input;
  const value = frameRealism(plan, slot);
  if (value === null) return null;
  const place = takesPlace(slot);
  const bar = composedBar({
    place,
    photo: input.photo,
    cutouts: input.cutouts,
  });
  const project = projectRealism(plan);
  const coming =
    making(view) ||
    (setting !== null && settingOnItsWay(setting)) ||
    (TAKEN.includes(view.state) && input.made !== value);
  // Its own choice, not what it is: a frame generated only for want of a
  // place chose nothing.
  const apart = place && slot.realism !== undefined && slot.realism !== project;
  return {
    value,
    composable: bar === null,
    line: bar ?? MEANS[value],
    // A frame set in no place has no other way to be made.
    next: place && coming ? NEXT_TAKE : null,
    own: apart
      ? `Only this frame. The project uses ${REALISM_LABEL[project]}.`
      : null,
  };
}
