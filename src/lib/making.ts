import type { JobLike, SlotView } from "@/domain/plan";

// A take being made: "waiting" for its turn in the queue, or "running".
export type Making = "waiting" | "running";

// A second try waiting its turn is "retrying" to the maker, but nothing runs.
// A composed frame has no job of its own in the queue: its view says which.
export function makingOf(view: SlotView, job?: JobLike): Making | null {
  if (view.composing) return view.composing;
  const made =
    view.state === "generating" ||
    view.state === "retrying" ||
    (view.state === "queued" && view.inBatch);
  if (!made) return null;
  return job?.status === "queued" ? "waiting" : "running";
}

export interface Shown {
  take?: string;
  making: Making | null;
  word?: string;
  // The last thing that happened was a new take landing.
  landed: boolean;
}

// What the print shows next. A new take is held back, with the old one still
// out of focus, until its file has loaded ("arriving"): otherwise the old take
// would come into focus and then jump. A take that failed or was stopped
// brings back the same picture, and nothing lands.
export function nextShown(
  shown: Shown,
  next: Omit<Shown, "landed">,
): { shown: Shown; arriving: boolean } {
  if (
    shown.making &&
    !next.making &&
    next.take !== undefined &&
    next.take !== shown.take
  ) {
    return { shown, arriving: true };
  }
  const landed = next.making || shown.making ? false : shown.landed;
  const same =
    shown.take === next.take &&
    shown.making === next.making &&
    shown.word === next.word &&
    shown.landed === landed;
  return { shown: same ? shown : { ...next, landed }, arriving: false };
}
