import type { Card } from "@/domain/card";
import { fromMicros, toMicros } from "@/domain/generation-cost";
import {
  composedRefusal,
  type PlanSlot,
  type Realism,
  type SlotView,
} from "@/domain/plan";
import { overLimitLine } from "@/lib/month-limit-words";
import { testTakePrice } from "@/lib/slot-tune";

type Price = { typical: number; max: number };

// What a scene's next take costs, or why the queue would refuse it.
export type SceneQuote =
  | { typicalMicros: number; maxMicros: number }
  | { refusal: string };

export interface SceneOffer {
  // Its next take (the first, or another), at the queue's price.
  next: Price | null;
  // A cheap look at the direction, at low quality.
  test: Price | null;
  // Why there is no next take, in the reader's words.
  refusal: string | null;
  // The owner can set that right in Settings, among the providers.
  providers: boolean;
}

// Whether a scene can be asked for now: waiting for its first take or with one
// to review, and in no batch.
export const takeable = (slot: PlanSlot, view: SlotView): boolean =>
  slot.fill === "scene" &&
  !slot.off &&
  !view.inBatch &&
  (view.state === "queued" || view.state === "to-review");

export type PayOffer =
  | { price: Price }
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

// What a scene's panel can offer, decided once: a price only for what the
// queue would take now, else the reason. Null when nothing can be asked of it.
export function sceneOffer(input: {
  slot: PlanSlot;
  // How its next take is made (frameRealism): the model draws none of a
  // composed one.
  realism?: Realism | null;
  card: Card | undefined;
  view: SlotView;
  quote: SceneQuote | undefined;
  // Why its provider cannot take a paid call now (providerBlock).
  blocked: string | null;
  // The scene it is made from is not approved yet: the panel says so itself.
  waits: boolean;
  // Whether a take of this price fits this month's limit.
  fits: (maxMicros: number) => boolean;
  // Whom a member asks; null for the owner.
  ask: string | null;
}): SceneOffer | null {
  const { slot, card, view, quote, blocked, fits, ask } = input;
  if (!card || !takeable(slot, view) || input.waits) return null;
  const none = { next: null, test: null, providers: false };
  // Before its provider's reason: a key would not bring the take back.
  if (input.realism === "composed") {
    return { ...none, refusal: composedRefusal(slot.label) };
  }
  if (blocked) {
    return { ...none, refusal: blocked, providers: ask === null };
  }
  if (!quote) return null;
  if ("refusal" in quote) return { ...none, refusal: quote.refusal };
  const low = testTakePrice(slot, card);
  const test = low && fits(toMicros(low.max)) ? low : null;
  const pay = payOffer({ quote, blocked, fits, ask });
  return "refusal" in pay
    ? { next: null, test, ...pay }
    : { next: pay.price, test, refusal: null, providers: false };
}
