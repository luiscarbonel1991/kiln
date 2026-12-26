import { fromMicros, toMicros } from "@/domain/generation-cost";
import type { SlotView } from "@/domain/plan";
import { boardFailureWords, CUTOUTS_OFF } from "@/lib/cutout-words";
import { overLimitLine } from "@/lib/month-limit-words";
import {
  MOUNT_INTRO,
  MOUNT_REPLACES,
  MOUNTED,
  mountRefusalWords,
} from "@/lib/mount-words";
import { NO_PHOTO } from "@/lib/realism-words";
import type { SceneQuote } from "@/lib/scene-offer";
import {
  type FrameCutout,
  type FrameSettingView,
  SETTING_FAILED,
  SETTING_SAID,
  type SettingState,
  settingOnItsWay,
} from "@/lib/setting-words";

// A composed frame's next step: cut the product's photo out (free), make the
// setting (paid), mount the photo on it (free). The step comes from the
// frame's state alone and whether a paid one can run from the key, the limit
// and the price alone, so no state can offer what the server would refuse.

const NO_REFERENCE = "It needs one photo of the product first.";
const IN_PROGRESS = "In progress. You can leave this page.";
const PHOTO_WAYS_OUT =
  "Set this frame to Generated, or add a photo on the product's page.";
const CUTOUTS_WAY_OUT = "Set this frame to Generated to make it now.";
const CUT_FIRST =
  "Cut out your product's photo first, on its page; it is free.";
const CUTTING =
  "Your product's photo is being cut out. Come back when it is done.";
const START = "One generated scene, then your photo goes on it, free.";

// Said of a frame whose setting has no price: its model has none pinned, is
// retired or is no longer listed.
export const SETTING_NO_MODEL =
  "This frame's model cannot make a setting now; pick another under Model.";

// What the step's button does: open the product's page, make the setting or
// another one (both paid), look for the marker again, or mount.
export type ComposedAction = "product" | "make" | "again" | "look" | "mount";

export interface ComposedStep {
  lines: string[];
  action: ComposedAction | null;
  // The take on show can be approved, beside the step.
  approve: boolean;
}

export interface ComposedState {
  // The project has its reference photo.
  reference: boolean;
  // The frame's own take is in the queue.
  inBatch: boolean;
  // The product is made from a photo.
  photo: boolean;
  setting: SettingState;
  // Why the setting failed, in the reader's words.
  failure: string | null;
  cutout: FrameCutout;
  // Why the found marker cannot take the photo.
  refusal: "angle" | "shape" | "size" | null;
  // The product's size, as dimensionsLabel writes it.
  size: string;
  // The take on show is the photo mounted on this setting.
  mounted: boolean;
  take: "none" | "take" | "approved";
  view: SlotView;
}

type Next = Pick<ComposedStep, "lines" | "action">;

const say = (action: ComposedStep["action"], ...lines: string[]): Next => ({
  lines,
  action,
});

// The cut-out comes before anything paid; null once it is done.
function cutoutStep({ state, reason }: FrameCutout): Next | null {
  switch (state) {
    case "off":
      return say(null, CUTOUTS_OFF, CUTOUTS_WAY_OUT);
    case "none":
      return say("product", CUT_FIRST);
    case "queued":
    case "running":
      return say("product", CUTTING);
    case "failed":
      return say(
        "product",
        `Kiln could not cut out your product's photo: ${boardFailureWords(reason)}`,
      );
    case "done":
      return null;
  }
}

function foundStep(s: ComposedState): Next {
  if (s.refusal) return say("again", mountRefusalWords(s.refusal, s.size));
  if (s.mounted) return say("again", MOUNTED);
  return s.take === "none"
    ? say("mount", MOUNT_INTRO)
    : say("mount", MOUNT_INTRO, MOUNT_REPLACES);
}

function settingStep(s: ComposedState): Next {
  const said = SETTING_SAID[s.setting] ?? "";
  switch (s.setting) {
    case "found":
      return foundStep(s);
    case "missing":
    case "ambiguous":
    case "cut-off":
      return say("again", said);
    case "unchecked":
      return say("look", said);
    case "failed":
      return say("make", SETTING_FAILED, ...(s.failure ? [s.failure] : []));
    default:
      return say("make", START);
  }
}

// The first that applies: what is missing or on its way, then the cut-out,
// then the setting and the mount.
function nextStep(s: ComposedState): Next {
  if (!s.reference) return say(null, NO_REFERENCE);
  if (s.inBatch) return say(null, IN_PROGRESS);
  if (!s.photo) return say("product", NO_PHOTO, PHOTO_WAYS_OUT);
  if (settingOnItsWay(s.setting)) {
    return say(null, SETTING_SAID[s.setting] ?? "");
  }
  return cutoutStep(s.cutout) ?? settingStep(s);
}

// A frame whose take is approved or delivered shows its approval and no step.
export function composedStep(s: ComposedState): ComposedStep {
  if (s.view.state === "approved" || s.view.state === "delivered") {
    return { lines: [], action: null, approve: false };
  }
  return {
    ...nextStep(s),
    approve: s.view.state === "to-review" && !s.view.test,
  };
}

export type PayOffer =
  | { price: { typical: number; max: number } }
  // Why it cannot run, in the reader's words, and whether the owner can set
  // that right among the providers.
  | { refusal: string; providers: boolean };

// Whether something paid can run now: its provider's key first, then its
// model's price, then this month's limit. A member reads no amount and is
// sent to no setting.
export function payOffer(input: {
  quote: SceneQuote;
  // Why its provider cannot take a paid call now (providerBlock).
  blocked: string | null;
  // Whether this much fits this month's limit.
  fits: (maxMicros: number) => boolean;
  // Whom a member asks; null for the owner.
  ask: string | null;
}): PayOffer {
  const { quote, blocked, fits, ask } = input;
  if (blocked) return { refusal: blocked, providers: ask === null };
  if ("refusal" in quote) return { refusal: quote.refusal, providers: false };
  if (!fits(quote.maxMicros)) {
    return {
      refusal:
        ask === null
          ? `It could cost up to $${fromMicros(quote.maxMicros).toFixed(2)}, over what is left of this month's limit. A cheaper model may fit.`
          : `${overLimitLine(ask)}.`,
      providers: false,
    };
  }
  return {
    price: {
      typical: fromMicros(quote.typicalMicros),
      max: fromMicros(quote.maxMicros),
    },
  };
}

export interface ComposedFooter extends ComposedStep {
  // The price of a paid step; null for a free one.
  price: { typical: number; max: number } | null;
  refusal: string | null;
  providers: boolean;
}

// The step with what it takes to pay for it: a paid one that cannot run keeps
// its sentence, says why and loses its button; a free one asks for nothing.
export function composedFooter(
  step: ComposedStep,
  pay: PayOffer,
): ComposedFooter {
  const free = { price: null, refusal: null, providers: false };
  if (step.action !== "make" && step.action !== "again") {
    return { ...step, ...free };
  }
  return "refusal" in pay
    ? { ...step, ...free, ...pay, action: null }
    : { ...step, ...free, price: pay.price };
}

// A composed frame's panel, from what the board knows of it: its footer, and
// its setting's own panel, which sells a setting only once the cut-out is
// done and one can be paid, so the two never disagree.
export function composedPanel(input: {
  reference: boolean;
  inBatch: boolean;
  photo: boolean;
  setting: FrameSettingView | null;
  hasTake: boolean;
  view: SlotView;
  blocked: string | null;
  fits: (maxMicros: number) => boolean;
  ask: string | null;
}): { footer: ComposedFooter; setting: FrameSettingView | null } {
  const { reference, inBatch, photo, setting, hasTake, view } = input;
  const { blocked, fits, ask } = input;
  const cutout = setting?.cutout ?? { state: "none" as const, reason: null };
  const price = setting?.price;
  const pay = payOffer({
    quote: price
      ? {
          typicalMicros: toMicros(price.typical),
          maxMicros: toMicros(price.max),
        }
      : { refusal: SETTING_NO_MODEL },
    blocked,
    fits,
    ask,
  });
  const step = composedStep({
    reference,
    inBatch,
    photo,
    setting: setting?.state ?? "none",
    failure: setting?.failure ?? null,
    cutout,
    refusal: setting?.refusal ?? null,
    size: setting?.size ?? "",
    mounted: setting?.mount?.state === "mounted",
    take: hasTake ? "take" : "none",
    view,
  });
  const sold = cutout.state === "done" && "price" in pay;
  return {
    footer: composedFooter(step, pay),
    setting: setting && !sold ? { ...setting, held: true } : setting,
  };
}
