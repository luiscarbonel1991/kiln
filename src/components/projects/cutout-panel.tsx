"use client";

import { useRouter } from "next/navigation";
import { type CSSProperties, useEffect, useState, useTransition } from "react";
import { cutOutPhotoAction } from "@/app/actions/products";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/icons";
import {
  type CutoutView,
  cutoutPanel,
  MASK_LOADING,
  MASK_UNREADABLE,
  SHOW_CUTOUT,
  SHOW_PHOTO,
} from "@/lib/cutout-words";

const LINE = "font-sans text-[0.8125rem] leading-relaxed";
const NOTE = `${LINE} text-on-surface-mid`;
// The size and shape of the page's own Save button, so the two read as one
// page's controls.
const CONTROL =
  "h-10 w-full sm:w-auto sm:self-start rounded-field px-5 font-semibold";

const POLL_MS = 2000;
// A hidden tab keeps polling, slower.
const HIDDEN_POLL_MS = 15_000;

// The photo seen through its mask: white keeps, black drops, grey is the soft
// edge. The mask is stretched over the image's own box, which has the photo's
// proportions, so the two line up.
function throughMask(maskUrl: string): CSSProperties {
  const image = `url(${JSON.stringify(maskUrl)})`;
  return {
    maskImage: image,
    WebkitMaskImage: image,
    maskMode: "luminance",
    maskSize: "100% 100%",
    WebkitMaskSize: "100% 100%",
    maskRepeat: "no-repeat",
    WebkitMaskRepeat: "no-repeat",
  };
}

const isView = (value: unknown): value is CutoutView =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as CutoutView).state === "string" &&
  typeof (value as CutoutView).photoUrl === "string";

// The cut-out of a product's saved photo, on its page: ask for it, wait for
// it, look at it. The cut-out is the photo's own picture behind a CSS mask;
// nothing is composed or kept in the browser. Everyone in the studio gets the
// same panel.
export function CutoutPanel({
  productId,
  name,
  view,
}: {
  productId: string;
  name: string;
  view: CutoutView;
}) {
  const router = useRouter();
  // What the action or a poll answered since the page's view was made; a
  // fresh view from the page replaces it.
  const [live, setLive] = useState<{ of: CutoutView; view: CutoutView } | null>(
    null,
  );
  const current = live && live.of === view ? live.view : view;
  const [error, setError] = useState<string | null>(null);
  const [showPhoto, setShowPhoto] = useState(false);
  const [asking, startAsking] = useTransition();
  // Whether the page can read the mask from storage (another origin).
  const [read, setRead] = useState<{ url: string; ok: boolean } | null>(null);

  const words = cutoutPanel(current);
  const waiting = words.busy;
  const { state, maskUrl } = current;

  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      try {
        const res = await fetch(`/api/products/${productId}/cutout`, {
          cache: "no-store",
        });
        const next: unknown = res.ok ? await res.json() : null;
        if (!stopped && (res.status === 404 || isView(next))) {
          if (isView(next) && next.state !== state) {
            setLive({ of: view, view: next });
            router.refresh();
          } else if (res.status === 404) {
            router.refresh();
          }
        }
      } catch {
        // a missed poll is retried on the next tick
      } finally {
        inFlight = false;
      }
      if (!stopped) {
        timer = setTimeout(tick, document.hidden ? HIDDEN_POLL_MS : POLL_MS);
      }
    };
    const wake = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [productId, state, waiting, view, router]);

  // A CSS mask is fetched with CORS: a mask the page cannot read would hide
  // the whole photo. It is loaded once the same way first, and the cut-out
  // shows only when that worked.
  useEffect(() => {
    if (state !== "done" || !maskUrl) return;
    let stopped = false;
    const probe = new Image();
    probe.crossOrigin = "anonymous";
    probe.onload = () => {
      if (!stopped) setRead({ url: maskUrl, ok: true });
    };
    probe.onerror = () => {
      if (!stopped) setRead({ url: maskUrl, ok: false });
    };
    probe.src = maskUrl;
    return () => {
      stopped = true;
    };
  }, [state, maskUrl]);

  const done = words.picture === "cutout" && maskUrl !== null;
  const readable = done && read?.url === maskUrl ? read.ok : null;
  const cutOut = done && readable === true && !showPhoto;

  const ask = () =>
    startAsking(async () => {
      setError(null);
      const result = await cutOutPhotoAction(productId);
      if ("error" in result) {
        setError(result.error);
        return;
      }
      setLive({ of: view, view: result });
      router.refresh();
    });

  const button = words.button;
  const toggles = button?.testId === "cutout-toggle";
  // A finished cut-out is said to be one only once the page has read its
  // mask; if it cannot, the sentence about storage stands in its place.
  const sentence = !done
    ? words.sentence
    : readable === null
      ? MASK_LOADING
      : readable
        ? words.sentence
        : MASK_UNREADABLE;

  return (
    <section
      id="cutout"
      data-testid="cutout-panel"
      aria-label="Cut-out"
      className="flex scroll-mt-20 flex-col gap-3 rounded-render border border-border-soft bg-card p-3"
    >
      <h2 className="font-sans text-sm font-semibold text-foreground">
        Cut-out
      </h2>
      <div className="overflow-hidden rounded-field bg-background">
        {/* biome-ignore lint/performance/noImgElement: the stored photo itself, shown as is behind its mask */}
        <img
          src={current.photoUrl}
          alt={cutOut ? `${name}, cut out` : name}
          className="mx-auto block h-auto max-h-80 w-auto max-w-full object-contain"
          style={cutOut && maskUrl ? throughMask(maskUrl) : undefined}
        />
      </div>
      <div className="flex flex-col gap-1">
        <output
          aria-live="polite"
          className={`${readable === false ? `${LINE} text-fail` : NOTE} flex items-start gap-2`}
        >
          {waiting ? (
            <Spinner
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0 animate-spin"
            />
          ) : null}
          <span>{sentence}</span>
        </output>
        {words.note ? <p className={NOTE}>{words.note}</p> : null}
      </div>
      {button && toggles && readable === true ? (
        <Button
          type="button"
          variant="outline"
          data-testid={button.testId}
          className={CONTROL}
          onClick={() => setShowPhoto((shown) => !shown)}
        >
          {showPhoto ? SHOW_CUTOUT : SHOW_PHOTO}
        </Button>
      ) : null}
      {button && !toggles ? (
        <Button
          type="button"
          data-testid={button.testId}
          className={`${CONTROL} shadow-button`}
          disabled={waiting || asking}
          onClick={ask}
        >
          {asking ? <Spinner /> : null}
          {button.label}
        </Button>
      ) : null}
      {error ? (
        <p aria-live="assertive" className={`${LINE} text-fail`}>
          {error}
        </p>
      ) : null}
    </section>
  );
}
