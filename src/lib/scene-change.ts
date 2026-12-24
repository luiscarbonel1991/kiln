import { z } from "zod";
import { colourTextWarning } from "@/domain/colour-text";
import {
  type PlanSlot,
  type ProjectPlan,
  type SlotRef,
  type SlotView,
  withSlotLook,
  withSlotPlace,
  withSlotTuning,
} from "@/domain/plan";
import { frameLook, slotLook, slotView } from "@/domain/plan-look";
import { colourOf, type Product } from "@/domain/product";
import { styleName } from "@/domain/product-look";
import {
  CameraStop,
  DistanceStop,
  effectiveKnobs,
  KNOBS,
  type KnobChoice,
  KnobKey,
  knobStops,
  LightStop,
  PropsStop,
  SettingStop,
  ShadowStop,
} from "@/domain/scene-knobs";
import { kilnPick, type ThreeQuarterView } from "@/domain/scene-reference";
import { type TuneView, tuneLock } from "@/lib/slot-tune";

// A free change to one scene: its knobs, its place, its colour and style, as
// an agent makes it (tune_frame) or suggests it (suggest_tuning), and as the
// maker applies a suggestion.

// A knob's stops for a client: each stop's key and what it does.
const knobHelp = (knob: KnobKey) =>
  `${KNOBS[knob].label}: ${knobStops(knob)
    .map((stop) => {
      const about = (KNOBS[knob].stops as Record<string, { label: string }>)[
        stop
      ];
      return `${stop} (${about.label})`;
    })
    .join(", ")}; "default" returns it to the scene's own.`;

const knob = <S extends z.ZodEnum>(stops: S, key: KnobKey) =>
  stops.or(z.literal("default")).optional().describe(knobHelp(key));

const KnobsInput = z
  .object({
    setting: knob(SettingStop, "setting"),
    camera: knob(CameraStop, "camera"),
    distance: knob(DistanceStop, "distance"),
    light: knob(LightStop, "light"),
    shadow: knob(ShadowStop, "shadow"),
    props: knob(PropsStop, "props"),
  })
  .strict();

export const SceneChange = z.object({
  knobs: KnobsInput.optional(),
  place: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .nullable()
    .optional()
    .describe("Where the scene stands, in a few words; null clears it."),
  colour: z
    .string()
    .min(1)
    .max(64)
    .nullable()
    .optional()
    .describe("A colour key of the product; null for the project's."),
  style: z
    .string()
    .min(1)
    .max(64)
    .nullable()
    .optional()
    .describe(
      'A style key of the product, or "original"; null for the project\'s.',
    ),
});
export type SceneChange = z.infer<typeof SceneChange>;

export const knobChoices = ({ knobs = {} }: SceneChange): KnobChoice[] =>
  KnobKey.options.flatMap((k): KnobChoice[] => {
    const stop = knobs[k];
    if (stop === undefined) return [];
    return [{ knob: k, stop: stop === "default" ? null : stop } as KnobChoice];
  });

export const relooks = (change: SceneChange): boolean =>
  change.colour !== undefined || change.style !== undefined;

export const retunes = (change: SceneChange): boolean =>
  change.place !== undefined || knobChoices(change).length > 0;

// The plan with the change's place, then its knobs: a setting it names wins
// over the one a place brings.
export function withSceneChange(
  plan: ProjectPlan,
  ref: SlotRef,
  change: SceneChange,
): ProjectPlan {
  return knobChoices(change).reduce(
    (p, choice) => withSlotTuning(p, ref, choice),
    change.place === undefined ? plan : withSlotPlace(plan, ref, change.place),
  );
}

export const planSlot = (
  plan: ProjectPlan | null | undefined,
  ref: SlotRef,
): PlanSlot | undefined =>
  plan?.destinations
    .find((d) => d.destinationId === ref.destinationId)
    ?.slots.find((s) => s.key === ref.slotKey);

export interface ChangeLine {
  what: string;
  from: string;
  to: string;
}

interface ChangeInput {
  plan: ProjectPlan;
  ref: SlotRef;
  change: SceneChange;
  // The product the project follows; null when it has none.
  product: Product | null;
  masterUrl?: string;
}

const stopLabel = (key: KnobKey, stop: string | undefined) =>
  (KNOBS[key].stops as Record<string, { label: string }>)[stop ?? "any"]
    ?.label ??
  stop ??
  "";

const PLACES = "the product's places, in order";

function changed({ plan, ref, change, product }: ChangeInput): ProjectPlan {
  const slot = planSlot(plan, ref);
  if (!relooks(change)) return withSceneChange(plan, ref, change);
  if (!product) {
    throw new Error("Only a planned project with a product takes a look.");
  }
  if (slot?.fill !== "scene" || slot.versionOf) {
    throw new Error("Only a scene takes a colour and style of its own.");
  }
  const { colour, style } = change;
  const chosen = frameLook(product, plan, slot.look, { colour, style });
  if ("refused" in chosen) throw new Error(chosen.refused);
  return withSceneChange(withSlotLook(plan, ref, chosen.look), ref, change);
}

// Everything the change would move, from what to what, in the words the
// scene's controls use; what comes with it too (a place takes a hero off its
// plain backdrop). Empty when the scene is already so. Throws, in words, for a
// choice the scene does not offer.
export function previewChange(input: ChangeInput): ChangeLine[] {
  const { plan, ref, product, masterUrl } = input;
  const next = changed(input);
  const [before, after] = [planSlot(plan, ref), planSlot(next, ref)];
  if (!before || !after) return [];
  // Kiln draws the view from above again for a new look, so its pick is read
  // from the same view on both sides.
  const above: ThreeQuarterView | null = product
    ? slotView(plan, before, masterUrl, product)
    : null;
  const stops = (slot: PlanSlot) =>
    slot.knobs
      ? effectiveKnobs(
          slot.knobs,
          slot.tuned,
          kilnPick(slot.knobs, above),
          slot.learned,
        ).stops
      : {};
  const [was, is] = [stops(before), stops(after)];
  const lines: ChangeLine[] = KnobKey.options.map((k) => ({
    what: KNOBS[k].label,
    from: stopLabel(k, was[k]),
    to: stopLabel(k, is[k]),
  }));
  lines.push({
    what: "Place",
    from: before.place ?? PLACES,
    to: after.place ?? PLACES,
  });
  if (product) {
    const [old, now] = [
      slotLook(plan, before, product),
      slotLook(next, after, product),
    ];
    lines.push(
      {
        what: "Colour",
        from: colourOf(product, old.colour).name,
        to: colourOf(product, now.colour).name,
      },
      {
        what: "Style",
        from: styleName(product, old.style),
        to: styleName(product, now.style),
      },
    );
  }
  return lines.filter((line) => line.from !== line.to);
}

// What keeps this change from the scene's prompt, and whether any of it still
// reaches the next take: a field written in the editor stops only the choices
// that write there, the scene's own prompt all of them.
export function heldBack(
  change: SceneChange,
  inert: TuneView["inert"],
): { inert: TuneView["inert"]; reads: boolean } {
  const writes = new Set<string>([
    ...knobChoices(change).map((c) => KNOBS[c.knob].field),
    ...(change.place !== undefined ? ["scene"] : []),
  ]);
  const fields = inert.fields.filter((f) => writes.has(f));
  return {
    inert: { prompt: inert.prompt, fields },
    reads: !inert.prompt && (relooks(change) || fields.length < writes.size),
  };
}

export interface SuggestedState {
  // Open to apply, already so on the scene, refused for now (`why`), or its
  // scene is no longer in the project.
  state: "open" | "in-place" | "blocked" | "gone";
  changes: ChangeLine[];
  why: string | null;
  // What in the product's text contradicts the colour it would show.
  warning: string | null;
}

// Where a suggestion stands on the plan as it is now, so a card never offers
// what the server would refuse, and one moved again by hand is open again.
export function suggestedState(
  input: ChangeInput & { view: SlotView },
): SuggestedState {
  const none = { changes: [], why: null, warning: null };
  if (planSlot(input.plan, input.ref)?.fill !== "scene") {
    return { ...none, state: "gone" };
  }
  try {
    const changes = previewChange(input);
    if (changes.length === 0) return { ...none, state: "in-place" };
    const { product, change } = input;
    const warning =
      product && change.colour
        ? colourTextWarning(product, change.colour)
        : null;
    const why = tuneLock(input.view);
    return {
      state: why ? "blocked" : "open",
      changes,
      why,
      warning: warning ?? null,
    };
  } catch (error) {
    return {
      ...none,
      state: "blocked",
      why: error instanceof Error ? error.message : "It cannot be made now.",
    };
  }
}
