import type { Card } from "@/domain/card";
import { colourTextWarning } from "@/domain/colour-text";
import { modelEntry } from "@/domain/model-defaults";
import { takeEstimate } from "@/domain/model-routing";
import {
  type PlanSlot,
  type ProjectPlan,
  type SlotView,
  takesPlace,
} from "@/domain/plan";
import { projectLook } from "@/domain/plan-look";
import { colourOf, type Product } from "@/domain/product";
import {
  ORIGINAL,
  productStyles,
  resolveLook,
  styleName,
} from "@/domain/product-look";
import { suggestedReason, type TakeCheck } from "@/domain/qc";
import type { JobView } from "@/domain/queue";
import {
  effectiveKnobs,
  KNOBS,
  type KnobChoice,
  type KnobKey,
  knobStops,
  knobSummary,
  REASONS,
  ReasonKey,
  reasonMove,
  type Stop,
} from "@/domain/scene-knobs";
import {
  kilnPick,
  looksDown,
  type ThreeQuarterView,
} from "@/domain/scene-reference";

// What the board's Tune shows for one scene slot: its knobs with the stop each
// applies (the maker's, or the scene's default), whether they can be turned
// now, what keeps them from reaching the prompt, and what the model reads.
// A take to review adds what may be off about it (each reason moves a knob).
// What a new take costs is the queue's to say (sceneQuotes).

const DIRECTION = ["scene", "composition", "lighting"] as const;
type Direction = (typeof DIRECTION)[number];

export interface TuneKnob {
  key: KnobKey;
  label: string;
  stop: string;
  // The maker set it (else it is a kept lesson's, Kiln's pick or the
  // scene's default).
  chosen: boolean;
  // A lesson the maker kept for the family set it.
  learned: boolean;
  // Kiln set it over the scene's default (a little above, once the view
  // from above exists).
  picked: boolean;
  stops: { key: string; label: string; hint: string }[];
}

export interface TuneView {
  summary: string;
  knobs: TuneKnob[];
  // Why the knobs cannot be turned now, or null.
  locked: string | null;
  // What keeps the knobs from the prompt: the card's own prompt, or a
  // direction field written in the editor.
  inert: { prompt: boolean; fields: Direction[] };
  // The direction the model reads now; null before the reference exists.
  reads: Record<Direction, string> | null;
  // The whole prompt the next take sends, what it must never show and how
  // many images go with the reference (DOGFOOD #42); null when unknown.
  prompt: { text: string; negative: string; images: number } | null;
  // What may be off about the take to review, each with the knob it moves;
  // `suggested` when Kiln's check of the take points to it.
  reasons: {
    key: ReasonKey;
    label: string;
    move: KnobChoice;
    suggested?: boolean;
  }[];
  // Why the last take failed, even when an earlier one still shows.
  error: string | null;
  // Where the scene stands: its own place (the maker's) or null for the
  // product's places in order, the places to pick from, and whether picking
  // one puts a hero in its place. Null when the scene takes no place.
  place: {
    own: string | null;
    options: TunePlace[];
    putsInPlace: boolean;
  } | null;
  // The image the next take edits, when Kiln drew a view from above: that
  // view for a camera looking down, else the front. Null without one.
  startsFrom: "above" | "front" | null;
  // The colour and style the scene shows; null when the product shows in one
  // look only.
  look: TuneLook | null;
}

export interface TuneLookOption {
  // null: the project's.
  key: string | null;
  label: string;
  face?: string;
  // Why it cannot be picked; absent when it can.
  refused?: string;
  // What in the product's text contradicts the colour (colourTextWarning).
  warning?: string;
}

export interface TuneLook {
  colours: TuneLookOption[];
  // Empty for a product with one design.
  styles: TuneLookOption[];
  // The scene's own colour and style, null where it shows the project's.
  colour: string | null;
  style: string | null;
  // Why the scene cannot take a look of its own, else null.
  refused: string | null;
}

const warningOf = (product: Product, colour: string) => {
  const warning = colourTextWarning(product, colour);
  return warning ? { warning } : {};
};

// The looks a scene can show: the project's, or one of the product's colours
// and styles. A version shows its source's, so it offers none.
export function tuneLook(
  product: Product,
  plan: ProjectPlan,
  slot: PlanSlot,
): TuneLook | null {
  if (slot.fill !== "scene" || slot.versionOf) return null;
  const styles = productStyles(product);
  if (product.colours.length < 2 && styles.length === 0) return null;
  const project = projectLook(plan, product);
  const own = resolveLook(product, slot.look);
  return {
    colours: [
      {
        key: null,
        label: `The project's (${colourOf(product, project.colour).name})`,
        ...warningOf(product, project.colour),
      },
      ...product.colours.map((c) => ({
        key: c.key,
        label: c.name,
        face: c.face,
        ...(c.inStock ? {} : { refused: `${c.name} is out of stock` }),
        ...warningOf(product, c.key),
      })),
    ],
    styles:
      styles.length === 0
        ? []
        : [
            {
              key: null,
              label: `The project's (${styleName(product, project.style)})`,
            },
            { key: ORIGINAL, label: styleName(product, null) },
            ...styles.map((st) => ({ key: st.key, label: st.name })),
          ],
    colour:
      slot.look?.colour && own.colour === slot.look.colour ? own.colour : null,
    style: slot.look?.style ? (own.style ?? ORIGINAL) : null,
    refused:
      product.source.kind === "vector"
        ? null
        : "Kiln draws other colours and styles from a design file; this product has none.",
  };
}

export interface TunePlace {
  place: string;
  // A place of use of the product, or one a market brief note suggests.
  from: "product" | "brief";
}

// A test take (DOGFOOD #53): the scene at its model's low quality, priced; null
// for a version, or when its model has no low quality.
export function testTakePrice(
  slot: PlanSlot,
  card: Card | undefined,
): { typical: number; max: number } | null {
  if (slot.fill !== "scene" || slot.versionOf || !card) return null;
  if (!modelEntry(card.model)?.qualities?.includes("low")) return null;
  return takeEstimate(
    { ...card.model, quality: "low" },
    card.references.length,
    null,
  );
}

// Why a scene cannot be tuned now, or null: the server refuses the same.
export function tuneLock(view: SlotView): string | null {
  if (
    view.inBatch ||
    view.state === "generating" ||
    view.state === "retrying"
  ) {
    return "In the queue: tune it when it is done.";
  }
  return view.state === "approved" || view.state === "delivered"
    ? "Approved: undo the approval to tune it."
    : null;
}

// What keeps a scene's choices from its prompt.
export const inertOf = (card: Card | undefined): TuneView["inert"] => ({
  prompt: (card?.promptOverride ?? "").trim() !== "",
  fields: card
    ? DIRECTION.filter((k) => card.fields[k].source === "local")
    : [],
});

// The same, as the maker reads it.
export function inertLines({ prompt, fields }: TuneView["inert"]): string[] {
  return [
    ...(prompt
      ? [
          "This scene runs its own prompt from the editor; these choices reach it once that prompt is cleared.",
        ]
      : []),
    ...(fields.length > 0
      ? [
          `Written in the editor: ${fields.join(", ")}. These choices leave it as written.`,
        ]
      : []),
  ];
}

export function tuneView(input: {
  slot: PlanSlot;
  card?: Card;
  view: SlotView;
  job?: JobView;
  places?: TunePlace[];
  // The project's view from above, when it applies to its reference.
  above?: ThreeQuarterView | null;
  // The scene's colour and style (tuneLook).
  look?: TuneLook | null;
  // What the next take sends (scenePrompts).
  prompt?: { prompt: string; negative: string; images: number } | null;
  // What Kiln read in the take to review: its reason, when one helps.
  check?: TakeCheck | null;
}): TuneView | null {
  const { slot, card, view, job, places = [], above = null } = input;
  if (slot.fill !== "scene" || !slot.knobs) return null;
  const knobs = effectiveKnobs(
    slot.knobs,
    slot.tuned,
    kilnPick(slot.knobs, above),
    slot.learned,
  );
  const locked = tuneLock(view);
  const reviewing = view.state === "to-review" && locked === null && !!card;
  return {
    summary: knobSummary(knobs),
    knobs: knobs.offered.map((key) => {
      const stops = KNOBS[key].stops as Record<string, Stop>;
      return {
        key,
        label: KNOBS[key].label,
        stop: knobs.stops[key] ?? "any",
        chosen: knobs.chosen.includes(key),
        learned: knobs.learned.includes(key),
        picked: knobs.picked.includes(key),
        stops: (knobStops(key) as string[]).map((s) => ({
          key: s,
          label: stops[s].label,
          hint: stops[s].hint,
        })),
      };
    }),
    locked,
    inert: inertOf(card),
    reads: card
      ? {
          scene: card.fields.scene.value,
          composition: card.fields.composition.value,
          lighting: card.fields.lighting.value,
        }
      : null,
    reasons: reviewing
      ? ReasonKey.options.flatMap((key) => {
          const move = reasonMove(key, knobs);
          if (!move) return [];
          const suggested = input.check && suggestedReason(input.check) === key;
          return [
            {
              key,
              label: REASONS[key].label,
              move,
              ...(suggested ? { suggested: true } : {}),
            },
          ];
        })
      : [],
    error:
      view.error ?? (job?.status === "failed" ? (job.error ?? null) : null),
    startsFrom: above
      ? looksDown(knobs.stops.camera)
        ? "above"
        : "front"
      : null,
    place: takesPlace(slot)
      ? {
          own: slot.place ?? null,
          options: places,
          putsInPlace: slot.knobs?.setting !== undefined,
        }
      : null,
    look: input.look ?? null,
    prompt: input.prompt
      ? {
          text: input.prompt.prompt,
          negative: input.prompt.negative,
          images: input.prompt.images,
        }
      : null,
  };
}
