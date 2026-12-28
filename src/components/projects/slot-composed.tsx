"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { cutOutFrameAction } from "@/app/actions/frame-cutout";
import { mountProductAction } from "@/app/actions/frame-mount";
import {
  lookAgainSettingAction,
  makeSettingAction,
} from "@/app/actions/frame-setting";
import { PriceRange } from "@/components/projects/price-range";
import { useSlotPanel } from "@/components/projects/slot-panel-state";
import { Button } from "@/components/ui/button";
import { toMicros } from "@/domain/generation-cost";
import { type ComposedFooter, SCENE_BUTTON } from "@/lib/composed-step";
import {
  MOUNT_START,
  MOUNTING,
  type MountView,
  mountRequest,
} from "@/lib/mount-words";
import { PROVIDERS_HREF, SETTING_STALE } from "@/lib/setting-words";
import { cn } from "@/lib/utils";

const NOTE = "font-sans text-[0.78rem] leading-snug [overflow-wrap:anywhere]";
// Tall enough for a finger.
const PILL = "min-h-11 rounded-pill font-semibold";

// The step's button, by what it does: its place in the page, its words and
// what it says while its answer is on its way.
const RUNS = {
  cutout: { key: "cutout", label: "Cut out my photo", waits: "Queuing…" },
  make: { key: "make", label: SCENE_BUTTON.make, waits: "Queuing…" },
  again: { key: "make", label: SCENE_BUTTON.again, waits: "Queuing…" },
  look: { key: "look", label: "Look again", waits: "Looking…" },
  mount: { key: "mount", label: MOUNT_START, waits: MOUNTING },
} as const;

// A button waits disabled and may be gone after: the status takes its focus,
// beside whatever comes next, unless it was moved meanwhile.
function keepFocus(status: HTMLElement | null) {
  const at = status?.ownerDocument.activeElement;
  if (!at || at.tagName === "BODY" || status?.parentElement?.contains(at)) {
    status?.focus();
  }
}

const OVERTAKEN = {
  composed: "This frame is set to Composed now, so no take was made.",
  off: "This frame is switched off now, so no take was made.",
} as const;

// A take, or a composed frame's scene, was refused because its frame changed
// under the page: once the board catches up its button is gone, so the foot
// says it, a take's from what the frame is now. In the page, empty, on every
// scene, so it is announced.
export function SlotOvertaken({
  id,
  now,
}: {
  id: string;
  // Null while the model still draws the frame's takes.
  now: keyof typeof OVERTAKEN | null;
}) {
  const panel = useSlotPanel();
  const ref = useRef<HTMLDivElement>(null);
  const { overtaken = false, setOvertaken } = panel ?? {};
  // Switched off, the frame says so itself.
  const scene = overtaken === "scene" && now !== "off" ? SETTING_STALE : null;
  const take = overtaken === true && now ? OVERTAKEN[now] : null;
  const said = scene ?? take;
  useEffect(() => {
    if (!said) return;
    keepFocus(ref.current);
    // Said once: the frame turned again starts with nothing to say.
    return () => setOvertaken?.(false);
  }, [said, setOvertaken]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={cn("outline-none", said ? "" : "-mb-2")}
    >
      <p
        role="alert"
        data-testid={`${id}-overtaken`}
        className={cn(NOTE, "text-fail")}
      >
        {said}
      </p>
    </div>
  );
}

// A Composed frame's next step, at the foot of its panel: what it is and the
// buttons for it. It is in the page, empty, on every frame that can be set to
// Composed, so its first sentence is announced like each one after.
export function SlotComposed({
  projectId,
  destinationId,
  slotKey,
  footer,
  productHref,
  mount,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  // NO_STEP while the frame is Generated.
  footer: ComposedFooter;
  productHref: string;
  // The setting's mount section, whose choices the mount is sent with.
  mount: MountView | null;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [doing, setDoing] = useState(false);
  const panel = useSlotPanel();
  const statusRef = useRef<HTMLDivElement>(null);
  const id = `composed-${destinationId}-${slotKey}`;
  const frame = { projectId, destinationId, slotKey };
  const busy = pending || doing;
  const { action, price, approve } = footer;
  const empty = footer.lines.length === 0;
  const { overtaken, setOvertaken } = panel ?? {};
  // A scene was refused because the page was stale. The answer comes first,
  // then the page brought up to date, whose foot is a new one: with no step
  // left to say it beside, the refusal moves to SlotOvertaken. Beside a step
  // it stays an ordinary one, and goes with it.
  const stale = useRef(false);
  useEffect(() => {
    if (!stale.current) return;
    stale.current = false;
    if (footer.lines.length === 0) setOvertaken?.("scene");
  }, [footer, setOvertaken]);
  // A step on show again starts with nothing to say.
  useEffect(() => {
    if (!empty && overtaken === "scene") setOvertaken?.(false);
  }, [empty, overtaken, setOvertaken]);
  // A failure is said in the alert, whole, and nowhere else; the rest in the
  // status. Both are in the page before either has words.
  const said = footer.failed ? [] : footer.lines;
  const alarm = [
    ...(footer.failed ? footer.lines : []),
    ...(error && !empty ? [error] : []),
  ];
  const notes = [footer.replaces, footer.note].filter((line) => line != null);
  const quiet = !(
    said.length ||
    notes.length ||
    footer.warnings?.length ||
    footer.refusal
  );
  // Beside an approval, that one leads; a mount leads over the old take's.
  const second = approve && action !== "mount";
  const run = action && action !== "product" ? RUNS[action] : null;

  const ask = () => {
    if (action === "cutout") return cutOutFrameAction(frame);
    if (action === "look") return lookAgainSettingAction(frame);
    if (action === "mount") {
      return mountProductAction({ ...frame, ...mountRequest(mount) });
    }
    return price
      ? makeSettingAction({
          ...frame,
          // The price on the button: the queue refuses if its own is higher.
          shownMaxMicros: toMicros(price.max),
          // And whether the frame is still as it was shown.
          mounts: true,
          ended: footer.ended,
        })
      : null;
  };
  const go = () => {
    setDoing(true);
    panel?.setOvertaken(false);
    startTransition(async () => {
      const result = await ask();
      setDoing(false);
      setError(result && "error" in result ? result.error : null);
      stale.current = result !== null && "stale" in result;
      keepFocus(statusRef.current);
    });
  };

  // A refusal goes with the step it was of: turned to Generated and back, the
  // frame starts again.
  if (empty && error) setError(null);
  return (
    // Empty, it takes no room: its margin gives back the foot's gap.
    <div className={cn("flex flex-col", empty ? "-mb-2" : "gap-2")}>
      <div
        ref={statusRef}
        tabIndex={-1}
        aria-live="polite"
        data-testid={`${id}-status`}
        className={cn(
          "flex flex-col gap-1 outline-none",
          !empty && quiet && "-mb-2",
        )}
      >
        {[...said, ...notes].map((line) => (
          <p key={line} className={cn(NOTE, "text-on-surface-mid")}>
            {line}
          </p>
        ))}
        {footer.warnings?.map((line) => (
          <p key={line} className={cn(NOTE, "text-prov-brand")}>
            {line}
          </p>
        ))}
        {footer.refusal ? (
          <p className={cn(NOTE, "text-fail")}>{footer.refusal}</p>
        ) : null}
        {/* The button shows it; here it is only heard. */}
        {busy && run ? <p className="sr-only">{run.waits}</p> : null}
      </div>
      {/* What failed is said first; a refused click, by its button. */}
      <div
        role="alert"
        data-testid={`${id}-alert`}
        className={cn(
          "flex flex-col gap-1",
          footer.failed && "order-first",
          !empty && alarm.length === 0 && "-mb-2",
        )}
      >
        {alarm.map((line) => (
          <p key={line} className={cn(NOTE, "text-fail")}>
            {line}
          </p>
        ))}
      </div>
      {footer.providers ? (
        <Button
          asChild
          variant="outline"
          size="lg"
          className={cn(PILL, "self-start")}
          data-testid={`${id}-providers`}
        >
          <Link href={PROVIDERS_HREF}>Open Settings → Providers</Link>
        </Button>
      ) : null}
      {footer.adjust ? (
        <Button
          type="button"
          size="lg"
          variant="outline"
          aria-haspopup="dialog"
          data-testid={`${id}-adjust`}
          onClick={(event) => panel?.openSetting(true, event.currentTarget)}
          className={PILL}
        >
          Move, resize or relight
        </Button>
      ) : null}
      {run ? (
        <Button
          type="button"
          size="lg"
          variant={second ? "outline" : "default"}
          data-testid={`${id}-${run.key}`}
          disabled={busy}
          onClick={go}
          className={cn(
            PILL,
            second &&
              "border-primary bg-transparent text-primary hover:bg-primary/5 hover:text-primary",
          )}
        >
          {busy
            ? run.waits
            : action === "cutout" && footer.failed
              ? "Try again"
              : run.label}
          {price ? (
            <PriceRange price={price} className="text-[0.68rem]" />
          ) : null}
        </Button>
      ) : null}
      {action === "product" || footer.cutout ? (
        <Button
          asChild
          size="lg"
          variant="outline"
          className={PILL}
          data-testid={`${id}-product`}
        >
          <Link href={productHref}>Open the product</Link>
        </Button>
      ) : null}
    </div>
  );
}
