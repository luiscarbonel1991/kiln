"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { MakingVeil } from "@/components/making-veil";
import { isVideoUrl } from "@/lib/asset-url";
import { type Making, nextShown, type Shown } from "@/lib/making";
import { cn } from "@/lib/utils";
import "@/components/making-print.css";

// A file that never answers must not keep the print blurred.
const ARRIVE_MS = 15_000;

function whenLoaded(url: string, done: () => void): () => void {
  let over = false;
  const finish = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    done();
  };
  const timer = setTimeout(finish, ARRIVE_MS);
  if (isVideoUrl(url)) {
    const clip = document.createElement("video");
    clip.muted = true;
    clip.preload = "auto";
    clip.onloadeddata = finish;
    clip.onerror = finish;
    clip.src = url;
  } else {
    const image = new Image();
    image.src = url;
    image.decode().then(finish, finish);
  }
  return () => {
    over = true;
    clearTimeout(timer);
  };
}

const DRIFT = [
  { translate: "0 0" },
  { translate: "4% 3%", offset: 0.25 },
  { translate: "-4% -3%", offset: 0.75 },
  { translate: "0 0" },
];

// The blurred take drifts from where it rests, and goes back there from
// wherever it is when the work ends.
function useDrift(moving: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!moving || !el) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let drift: Animation | null = null;
    const sync = () => {
      drift?.cancel();
      drift = calm.matches
        ? null
        : el.animate(DRIFT, {
            duration: 18_000,
            easing: "ease-in-out",
            iterations: Number.POSITIVE_INFINITY,
          });
    };
    sync();
    calm.addEventListener("change", sync);
    return () => {
      calm.removeEventListener("change", sync);
      if (!drift) return;
      const from = getComputedStyle(el).translate;
      drift.cancel();
      if (el.isConnected && from !== "none") {
        el.animate([{ translate: from }, { translate: "0 0" }], {
          duration: 1100,
          easing: "cubic-bezier(0.22, 0.61, 0.36, 1)",
        });
      }
    };
  }, [moving]);
  return ref;
}

// What a print shows, out of focus while its next take is made: still while
// it waits its turn, under a moving veil of light once the work starts. The
// wrapper is there in every state, so the take that lands comes up out of the
// blur of the one before. Its word is for the eye: whoever draws it says the
// state in a live region.
export function MakingPrint({
  take,
  making,
  word,
  note,
  wordClassName,
  noteClassName,
  still = false,
  children,
}: {
  // The take to show, once it has loaded.
  take?: string;
  making: Making | null;
  // Its state in a word, on the print; none in a thumbnail.
  word?: string;
  // What to say on the print when nothing is being made.
  note?: string;
  wordClassName?: string;
  // Where the note stands, when not where the word does.
  noteClassName?: string;
  // A thumbnail: blurred, never moving.
  still?: boolean;
  // The take, drawn: kept as it was while the next one arrives.
  children: ReactNode;
}) {
  const [held, setHeld] = useState<{ shown: Shown; art: ReactNode }>({
    shown: { take, making, word, landed: false },
    art: children,
  });
  const { shown, arriving } = nextShown(held.shown, { take, making, word });
  const art = arriving ? held.art : children;
  if (shown !== held.shown || art !== held.art) setHeld({ shown, art });

  useEffect(() => {
    if (!arriving || !take) return;
    return whenLoaded(take, () =>
      setHeld((before) => ({
        ...before,
        shown: { take, making: null, landed: true },
      })),
    );
  }, [arriving, take]);

  const running = shown.making === "running";
  const drift = useDrift(running && !still);
  const label = shown.making ? shown.word : note;
  return (
    <div
      className="making-print"
      data-making={shown.making ?? undefined}
      data-landed={shown.landed || undefined}
    >
      <div ref={drift} className="making-take">
        {art}
      </div>
      {still ? null : <MakingVeil running={running} />}
      {label ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-3.75rem)] rounded-field bg-card/90 text-balance px-3 py-1 font-sans text-[0.8rem] font-semibold text-foreground shadow-render",
            wordClassName,
            shown.making ? undefined : noteClassName,
          )}
        >
          {label}
        </span>
      ) : null}
    </div>
  );
}
