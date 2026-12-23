import type { ReactNode } from "react";
import { MakingVeil } from "@/components/making-veil";
import type { SlotView } from "@/domain/plan";
import { cn } from "@/lib/utils";
import "@/components/making-print.css";

// A take being made: "waiting" for its turn in the queue, or "running".
export type Making = "waiting" | "running";

export function makingOf(view: SlotView): Making | null {
  if (view.state === "generating" || view.state === "retrying") {
    return "running";
  }
  return view.state === "queued" && view.inBatch ? "waiting" : null;
}

// What a print shows, out of focus while its next take is made: still while
// it waits its turn, under a moving veil of light once the work starts. The
// wrapper is there in every state, so the take that lands comes up out of the
// blur of the one before. Its word is for the eye: whoever draws it says the
// state in a live region.
export function MakingPrint({
  making,
  word,
  wordClassName,
  still = false,
  children,
}: {
  making: Making | null;
  // Its state in a word, on the print; none in a thumbnail.
  word?: string;
  wordClassName?: string;
  // A thumbnail: blurred, never moving.
  still?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="making-print" data-making={making ?? undefined}>
      <div className="making-take">{children}</div>
      {still ? null : <MakingVeil running={making === "running"} />}
      {making && word ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute bottom-3 left-3 rounded-pill bg-card/90 px-3 py-1 font-sans text-[0.8rem] font-semibold text-foreground shadow-render",
            wordClassName,
          )}
        >
          {word}
        </span>
      ) : null}
    </div>
  );
}
