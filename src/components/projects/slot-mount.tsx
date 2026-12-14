"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { mountProductAction } from "@/app/actions/frame-mount";
import { Button } from "@/components/ui/button";
import { MOUNT_TITLE, MOUNTING, type MountView } from "@/lib/mount-words";
import { cn } from "@/lib/utils";

const NOTE = "font-sans text-[0.7rem] leading-snug";

// A step moves 0.02 of the marker; the nudge is kept in hundredths (whole
// numbers) and divided once when sent, so it stays on the 0.01 grid.
const STEP = 2;
const BOUND = { dx: 50, dy: 50, size: 30 } as const;
type Axis = keyof typeof BOUND;

const STEPS: {
  key: string;
  axis: Axis;
  by: number;
  label: string;
  name: string;
}[] = [
  { key: "left", axis: "dx", by: -STEP, label: "←", name: "Move left" },
  { key: "up", axis: "dy", by: -STEP, label: "↑", name: "Move up" },
  { key: "down", axis: "dy", by: STEP, label: "↓", name: "Move down" },
  { key: "right", axis: "dx", by: STEP, label: "→", name: "Move right" },
];
const SIZES = [
  { key: "smaller", by: -STEP, label: "Smaller" },
  { key: "larger", by: STEP, label: "Larger" },
] as const;

// "Your product on it": under a found setting, the product's own photo laid
// on the marker, free. Every step, the front and the light mount again with
// the new choice; the words and the choices come from the board's view.
export function SlotMount({
  projectId,
  destinationId,
  slotKey,
  mount,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  mount: MountView;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [mounting, setMounting] = useState(false);
  const id = `mount-${destinationId}-${slotKey}`;
  const busy = pending || mounting;
  const front = mount.front ?? "nothing";
  const light = mount.light ?? "matched";

  const send = (next: {
    nudge: MountView["nudge"];
    front: "nothing" | "covering";
    light: "matched" | "photo";
  }) => {
    setMounting(true);
    startTransition(async () => {
      const result = await mountProductAction({
        projectId,
        destinationId,
        slotKey,
        nudge: {
          dx: next.nudge.dx / 100,
          dy: next.nudge.dy / 100,
          size: next.nudge.size / 100,
        },
        front: next.front,
        light: next.light,
      });
      setMounting(false);
      setError("error" in result ? result.error : null);
    });
  };
  const moved = (axis: Axis, by: number) =>
    Math.max(-BOUND[axis], Math.min(BOUND[axis], mount.nudge[axis] + by));
  const step = (axis: Axis, by: number) => {
    const value = moved(axis, by);
    if (value === mount.nudge[axis]) return;
    send({ nudge: { ...mount.nudge, [axis]: value }, front, light });
  };

  // The intro reads as the section's text; every other state's sentence is
  // announced in the live region as the board refreshes into it.
  const intro = mount.state === "ready" ? mount.lines : [];
  const said = mounting
    ? [MOUNTING]
    : mount.state === "ready"
      ? []
      : mount.lines;
  const refused = mount.state === "refused" || mount.state === "cutout-failed";
  return (
    <section
      aria-label={MOUNT_TITLE}
      className="flex flex-col gap-2 border-border-soft border-t pt-3"
    >
      <h4 className="font-serif text-[0.95rem] text-foreground">
        {MOUNT_TITLE}
      </h4>
      {intro.map((line) => (
        <p key={line} className={cn(NOTE, "text-on-surface-mid")}>
          {line}
        </p>
      ))}
      <div
        aria-live="polite"
        data-testid={`${id}-status`}
        className="flex flex-col gap-1"
      >
        {said.map((line) => (
          <p
            key={line}
            className={cn(
              NOTE,
              refused ? "text-fail" : "text-foreground",
              "[overflow-wrap:anywhere]",
            )}
          >
            {line}
          </p>
        ))}
      </div>
      {mount.warnings.map((line) => (
        <p
          key={line}
          className={cn(NOTE, "text-prov-brand [overflow-wrap:anywhere]")}
        >
          {line}
        </p>
      ))}
      {mount.cutoutHref ? (
        <Button
          asChild
          variant="outline"
          size="xs"
          className="self-start"
          data-testid={`${id}-cutout`}
        >
          <Link href={mount.cutoutHref}>Open the product</Link>
        </Button>
      ) : null}
      {mount.steps ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {STEPS.map((s) => (
              <Button
                key={s.key}
                type="button"
                variant="outline"
                size="xs"
                aria-label={s.name}
                data-testid={`${id}-${s.key}`}
                disabled={busy || moved(s.axis, s.by) === mount.nudge[s.axis]}
                onClick={() => step(s.axis, s.by)}
                className="min-w-8"
              >
                {s.label}
              </Button>
            ))}
            {SIZES.map((s) => (
              <Button
                key={s.key}
                type="button"
                variant="outline"
                size="xs"
                data-testid={`${id}-${s.key}`}
                disabled={busy || moved("size", s.by) === mount.nudge.size}
                onClick={() => step("size", s.by)}
              >
                {s.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {mount.front ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-pressed={front === "covering"}
                data-testid={`${id}-front`}
                disabled={busy}
                onClick={() =>
                  send({
                    nudge: mount.nudge,
                    front: front === "covering" ? "nothing" : "covering",
                    light,
                  })
                }
                className="aria-pressed:bg-secondary aria-pressed:text-foreground"
              >
                Keep what covers the marker
              </Button>
            ) : null}
            {mount.light ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-pressed={light === "photo"}
                data-testid={`${id}-light`}
                disabled={busy}
                onClick={() =>
                  send({
                    nudge: mount.nudge,
                    front,
                    light: light === "photo" ? "matched" : "photo",
                  })
                }
                className="aria-pressed:bg-secondary aria-pressed:text-foreground"
              >
                Light as in the photo
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {mount.start ? (
        <div className="flex items-center justify-end gap-3">
          {mount.replaces ? (
            <span className={cn(NOTE, "mr-auto text-on-surface-mid")}>
              {mount.replaces}
            </span>
          ) : null}
          <Button
            type="button"
            size="sm"
            data-testid={`${id}-start`}
            disabled={busy}
            onClick={() => send({ nudge: mount.nudge, front, light })}
          >
            {mounting ? MOUNTING : mount.start}
          </Button>
        </div>
      ) : null}
      <p
        role="alert"
        data-testid={`${id}-alert`}
        className="font-mono text-[0.6rem] text-fail [overflow-wrap:anywhere]"
      >
        {error}
      </p>
    </section>
  );
}
