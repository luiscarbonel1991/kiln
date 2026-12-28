// What the cut-out panel says in each state: a pure function of the view the
// server hands the browser. Owner and member read the same words. A failure
// is kept as a reason code; the sentence is made here, and a code nobody
// knows reads as "something went wrong", never as itself.

import type { CutoutReason } from "@/lib/cutout-reasons";

// What the browser receives about a product photo's cut-out. Nothing about
// the disk, the row or who is looking.
export interface CutoutView {
  // The product's saved photo.
  photoUrl: string;
  // "none": never cut out (or cut out by another segmenter than this Kiln's).
  state: "off" | "none" | "queued" | "running" | "done" | "failed";
  maskUrl: string | null;
  // What made the mask, or would: the row's when there is one that counts,
  // else the one this Kiln runs.
  segmenter: string;
  // Why it failed, as a code.
  reason: string | null;
  // Whether the local model's file is already on this Kiln.
  modelReady: boolean;
}

export interface CutoutPanelWords {
  sentence: string;
  note: string | null;
  button: { label: string; testId: string } | null;
  busy: boolean;
  // What shows first: the photo, or the photo through its mask.
  picture: "photo" | "cutout";
}

const FAKE = "fake";

// One name for the place ("this Kiln") and one closing form for whom to
// turn to ("ask whoever runs this Kiln"). No figure for memory: what a
// cut-out needs was measured on one machine, and the README carries it.
const REASONS: Record<CutoutReason, string> = {
  "model-unreachable":
    "it could not fetch its cut-out model (224 MB). Ask whoever runs this Kiln to run pnpm cutout:model where there is a network.",
  "model-mismatch":
    "the cut-out model it fetched was not the expected file, so it was deleted. Try again.",
  photo:
    "it cannot open this photo. Replace the photo in the form above with a PNG, JPEG or WebP of at most 8000 px on its longer side, and save.",
  timeout:
    "it took longer than two minutes. Try again; if it happens again, this Kiln may be short of memory.",
  runtime:
    "this Kiln cannot run its cut-out model. Ask whoever runs this Kiln to read the README's Cut-out section.",
  stopped:
    "Kiln stopped twice while cutting it out. Try again; if it happens again, this Kiln may be short of memory.",
  memory:
    "the machine stopped it, most likely for lack of memory. Try again; if it happens again, ask whoever runs this Kiln.",
  crashed:
    "its cut-out process stopped before it answered. Try again; if it happens again, ask whoever runs this Kiln.",
  other:
    "something went wrong on this Kiln. Try again; if it happens again, ask whoever runs this Kiln.",
};

// The reasons trying the same photo again cannot help: the way out is in
// the sentence, and no retry is offered.
const NO_RETRY: ReadonlySet<string> = new Set<CutoutReason>(["photo"]);
export const cutoutRetries = (reason: string | null): boolean =>
  reason === null || !NO_RETRY.has(reason);

// The models this Kiln can name, by the segmenter id a row records. One
// it has no name for is not named.
const MODEL_NAMES: Record<string, string> = {
  "birefnet-lite@de15b22": "BiRefNet lite",
};

// The model a segmenter id names, or null.
export function segmenterName(segmenter: string): string | null {
  return Object.hasOwn(MODEL_NAMES, segmenter) ? MODEL_NAMES[segmenter] : null;
}

function doneWords(segmenter: string): string {
  if (segmenter === FAKE) {
    return "A stand-in mask (mock mode). The real cut-out runs with KILN_CUTOUT=local.";
  }
  const model = segmenterName(segmenter);
  return model
    ? `Cut out by ${model} on this Kiln. The pixels are your photo's own.`
    : "Cut out on this Kiln. The picture is still your photo's own.";
}

// The rest of "Kiln could not cut out this photo: ".
export function failureWords(code: string | null): string {
  return code !== null && Object.hasOwn(REASONS, code)
    ? REASONS[code as CutoutReason]
    : REASONS.other;
}

// The same, on the board: the form that takes another photo is on the
// product's page.
export const boardFailureWords = (code: string | null): string =>
  code === "photo"
    ? "it cannot open this photo. On the product's page, replace it with a PNG, JPEG or WebP of at most 8000 px on its longer side, and save."
    : failureWords(code);

const START = { label: "Cut out the product", testId: "cutout-start" };

// The toggle of a finished cut-out, by what is showing.
export const SHOW_PHOTO = "Show the photo";
export const SHOW_CUTOUT = "Show the cut-out";

// The mask is in storage but the page could not read it (storage without a
// CORS rule for this address): the photo shows, with this.
export const MASK_UNREADABLE =
  "This Kiln's storage does not let the page read the mask. Ask whoever runs it to allow this address in the storage's CORS rules.";

// What a studio reads when it asks for one more than it may have queued or
// running at once (MAX_WAITING in cutout-repository.ts).
export const CUTOUTS_FULL =
  "Five of your studio's cut-outs are already waiting. Try again when one is done.";

// A finished cut-out whose mask the page has not read yet: nothing is said
// to be cut out before the page can show it.
export const MASK_LOADING = "Loading the cut-out…";

// Beside a cut-out's button, tried again too, on a Kiln that has not fetched
// its model yet. The amount keeps its unit when the line breaks.
export const CUTOUT_FETCHES =
  "The first cut-out fetches Kiln's model once (224\u00a0MB).";

// What comes before a mount, on the board and in the mount's own refusal.
export const CUT_OUT_FIRST = "Cut out your product's photo first; it is free.";
export const CUTOUTS_OFF =
  "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.";

export function cutoutPanel(view: CutoutView): CutoutPanelWords {
  const still = { note: null, busy: false, picture: "photo" } as const;
  const fetches =
    view.segmenter === FAKE || view.modelReady ? null : CUTOUT_FETCHES;
  switch (view.state) {
    case "off":
      return {
        ...still,
        sentence: CUTOUTS_OFF,
        button: null,
      };
    case "queued":
    case "running":
      return {
        ...still,
        sentence: "Cutting out the product…",
        button: START,
        busy: true,
      };
    case "done":
      return {
        ...still,
        sentence: doneWords(view.segmenter),
        button: { label: SHOW_PHOTO, testId: "cutout-toggle" },
        picture: "cutout",
      };
    case "failed": {
      const retries = cutoutRetries(view.reason);
      return {
        ...still,
        sentence: `Kiln could not cut out this photo: ${failureWords(view.reason)}`,
        note: retries ? fetches : null,
        button: retries ? { label: "Try again", testId: "cutout-retry" } : null,
      };
    }
    default:
      return {
        ...still,
        sentence:
          "Separate the product from its background, free, on this Kiln. Your photo stays as it is.",
        note: fetches,
        button: START,
      };
  }
}
