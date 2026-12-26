"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { mountProductAction } from "@/app/actions/frame-mount";
import {
  lookAgainSettingAction,
  makeSettingAction,
} from "@/app/actions/frame-setting";
import { Button } from "@/components/ui/button";
import { toMicros } from "@/domain/generation-cost";
import type { ComposedFooter } from "@/lib/composed-step";
import { MOUNT_START, MOUNTING, type MountView } from "@/lib/mount-words";
import { PROVIDERS_HREF } from "@/lib/setting-words";
import { cn } from "@/lib/utils";

const NOTE = "font-sans text-[0.78rem] leading-snug [overflow-wrap:anywhere]";
const PILL = "rounded-pill font-semibold";

// The step's button, by what it does: its place in the page, its words and
// what it says while its answer is on its way.
const RUNS = {
  make: { key: "make", label: "Make the setting", waits: "Queuing…" },
  again: { key: "make", label: "Make another setting", waits: "Queuing…" },
  look: { key: "look", label: "Look again", waits: "Looking…" },
  mount: { key: "mount", label: MOUNT_START, waits: MOUNTING },
} as const;

// A Composed frame's next step, at the foot of its panel: what it is and the
// one button for it. It stays in the page for as long as the frame is
// Composed, whatever the step, so each sentence the board refreshes into is
// announced.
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
  footer: ComposedFooter;
  productHref: string;
  // The setting's mount section, whose choices the mount is sent with.
  mount: MountView | null;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [doing, setDoing] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const id = `composed-${destinationId}-${slotKey}`;
  const frame = { projectId, destinationId, slotKey };
  const busy = pending || doing;
  const { action, price } = footer;
  const run = action && action !== "product" ? RUNS[action] : null;

  const ask = () => {
    if (action === "look") return lookAgainSettingAction(frame);
    if (action === "mount") {
      const { dx, dy, size } = mount?.nudge ?? { dx: 0, dy: 0, size: 0 };
      return mountProductAction({
        ...frame,
        nudge: { dx: dx / 100, dy: dy / 100, size: size / 100 },
        front: mount?.front ?? "nothing",
        light: mount?.light ?? "matched",
      });
    }
    return price
      ? makeSettingAction({
          ...frame,
          // The price on the button: the queue refuses if its own is higher.
          shownMaxMicros: toMicros(price.max),
        })
      : null;
  };
  const go = () => {
    setDoing(true);
    startTransition(async () => {
      const result = await ask();
      setDoing(false);
      setError(result && "error" in result ? result.error : null);
      // The button waits disabled and may be gone after: the status takes
      // its focus, beside whatever comes next, unless it was moved meanwhile.
      const status = statusRef.current;
      const at = status?.ownerDocument.activeElement;
      if (!at || at.tagName === "BODY" || status?.parentElement?.contains(at)) {
        status?.focus();
      }
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={statusRef}
        tabIndex={-1}
        aria-live="polite"
        data-testid={`${id}-status`}
        className="flex flex-col gap-1 outline-none"
      >
        {footer.lines.map((line) => (
          <p key={line} className={cn(NOTE, "text-on-surface-mid")}>
            {line}
          </p>
        ))}
        {footer.refusal ? (
          <p className={cn(NOTE, "text-fail")}>{footer.refusal}</p>
        ) : null}
        {/* The button shows it; here it is only heard. */}
        {busy && run ? <p className="sr-only">{run.waits}</p> : null}
      </div>
      {action === "product" ? (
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
      {footer.providers ? (
        <Button
          asChild
          variant="outline"
          size="sm"
          className="self-start rounded-pill"
          data-testid={`${id}-providers`}
        >
          <Link href={PROVIDERS_HREF}>Open Settings → Providers</Link>
        </Button>
      ) : null}
      {run ? (
        <Button
          type="button"
          size="lg"
          // Beside an approval, that one leads.
          variant={footer.approve ? "outline" : "default"}
          data-testid={`${id}-${run.key}`}
          disabled={busy}
          onClick={go}
          className={cn(
            PILL,
            footer.approve &&
              "border-primary bg-transparent text-primary hover:bg-primary/5 hover:text-primary",
          )}
        >
          {busy ? run.waits : run.label}
          {price ? (
            <span className="font-mono text-[0.68rem] font-normal opacity-85">
              ≈ ${price.typical.toFixed(2)}–{price.max.toFixed(2)}
            </span>
          ) : null}
        </Button>
      ) : null}
      <p
        role="alert"
        data-testid={`${id}-alert`}
        className={cn(NOTE, "text-fail")}
      >
        {error}
      </p>
    </div>
  );
}
