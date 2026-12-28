import type { SettingGenerationRequest } from "@/domain/generation-request";
import type { ModelConfig } from "@/domain/model-config";
import {
  type ProjectPlan,
  type SlotRef,
  SlotRefusal,
  settingRefusal,
} from "@/domain/plan";
import type { Product } from "@/domain/product";
import {
  markerSceneCues,
  type SceneDefaults,
  scenePlaces,
  sceneVariants,
} from "@/domain/scene-direction";
import { effectiveKnobs, KNOBS } from "@/domain/scene-knobs";
import { markerAsk } from "@/domain/scene-marker";
import { BaseUnderstanding } from "@/domain/understanding";

// A frame's setting: the place its scene stands in, at the frame's own stops,
// with one blank magenta marker of the product's real size where the product
// goes, for the mount step to lay the product's photo into. Built from the
// plan and the product every time it is queued, never from the frame's card,
// so the editor's own prompt and fields (which describe the product scene)
// never reach it. Kiln's own camera pick is left out: it is of the drawn
// product, while the mount lays a photo usually taken from the front.

export const SETTING_NEGATIVE =
  "text, letters, numbers, logos, labels, watermarks, people, hands, any other magenta or pink object";

// A frame a headline is set on: its place leaves the room the text needs.
const HEADLINE = {
  scene:
    "{use}, styled and inviting: any object of the scene sits beside the marker, never in front of it",
  composition:
    "the marker centred low in the frame, clean calm space across the top for a short headline",
} as const;
// What the "close" stop asks of a setting: its own words have the product fill
// the frame, against a marker seen whole at its real size.
const CLOSE_COMPOSITION =
  "the marker centred and close to the camera, its four edges well inside the frame";

// sceneVariants reads only these two fields of the understanding: a slot with
// no composition of its own sees the place whole, never the product filling
// the frame.
const SETTING_UNDERSTANDING = BaseUnderstanding.parse({
  subject: "",
  materials: "",
  composition: "the place seen whole, the marker at its real size in it",
  lighting: "soft natural light",
  mood: "",
  palette: [],
});

// The destination's scenes at their effective stops, and the frame's place
// among them: what a setting's direction reads. null for no such frame.
function sceneSlots(plan: ProjectPlan, ref: SlotRef) {
  const destination = plan.destinations.find(
    (d) => d.destinationId === ref.destinationId,
  );
  const scenes = (destination?.slots ?? []).filter(
    (s) => s.fill === "scene" && !s.versionOf,
  );
  const index = scenes.findIndex((s) => s.key === ref.slotKey);
  const slot = scenes[index];
  if (!slot) return null;
  const slots = scenes.map((s) =>
    s.knobs
      ? { ...s, knobs: effectiveKnobs(s.knobs, s.tuned, {}, s.learned).stops }
      : s,
  );
  return { slots, index, slot };
}

// Where a frame's setting stands, for its panel: the place its direction
// names, or, on a plain backdrop, the backdrop by the board's name for it;
// null when the direction names neither.
export function settingPlace(
  plan: ProjectPlan,
  ref: SlotRef,
  product: Product,
): string | null {
  const scenes = sceneSlots(plan, ref);
  if (!scenes) return null;
  const place = scenePlaces(scenes.slots, product.useContexts)[scenes.index];
  if (place) return place;
  return scenes.slots[scenes.index].knobs?.setting === "sweep"
    ? `on a ${KNOBS.setting.stops.sweep.short}`
    : null;
}

export function buildSettingRequest(input: {
  plan: ProjectPlan;
  ref: SlotRef;
  product: Product;
  // The frame card's model.
  model: ModelConfig;
  // The frame's recipe fieldDefaults.
  defaults?: SceneDefaults;
}): SettingGenerationRequest {
  const { plan, ref, product } = input;
  const refusal = settingRefusal(plan, ref);
  if (refusal) throw new SlotRefusal("refused", refusal);
  const scenes = sceneSlots(plan, ref);
  if (!scenes) throw new SlotRefusal("missing", "no such frame");
  const { slots, index, slot } = scenes;
  // The frames' own words pose the product (its angle, its design in view, how
  // much of the frame it fills), against a blank marker that faces the camera.
  const cues = markerSceneCues(product);
  const variant = sceneVariants(
    slots.map((s) => {
      const close = s.knobs?.distance === "close";
      return {
        ...s,
        scene: s.textTemplate && s.scene ? HEADLINE.scene : s.scene,
        composition: s.textTemplate
          ? HEADLINE.composition
          : close
            ? CLOSE_COMPOSITION
            : undefined,
        knobs: close ? { ...s.knobs, distance: "any" as const } : s.knobs,
      };
    }),
    { ...input.defaults, composition: undefined },
    SETTING_UNDERSTANDING,
    product.useContexts,
    cues,
  )[index];
  const place = scenePlaces(slots, product.useContexts)[index] ?? null;
  // sceneVariants adds the cues in a place only; a plain backdrop needs its
  // marker described too.
  const composition = place
    ? variant.composition
    : [variant.composition, ...cues.inPlace("", slots[index].knobs)].join("; ");
  const scene = variant.scene.replaceAll("the product", "the marker");
  const prompt = [
    `A real photograph of a place, with nothing placed in it but one marker: ${scene}.`,
    `Composition: ${composition}.`,
    `Lighting: ${variant.lighting}.`,
    "Nothing else in the scene is magenta or pink.",
    "Photorealistic, natural, sharp.",
  ].join(" ");
  return {
    kind: "setting",
    prompt,
    negative: SETTING_NEGATIVE,
    model: {
      ...input.model,
      aspect: slot.aspect ?? input.model.aspect,
      size: "2k",
    },
    marker: markerAsk(product, slots[index].knobs ?? {}, place),
  };
}
