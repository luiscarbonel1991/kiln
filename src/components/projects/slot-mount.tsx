"use client";

import Link from "next/link";
import { ToggleGroup } from "radix-ui";
import { useRef, useState, useTransition } from "react";
import { mountProductAction } from "@/app/actions/frame-mount";
import { Button } from "@/components/ui/button";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
} from "@/components/ui/icons";
import type { MountFront, MountLight } from "@/domain/mount";
import { MOUNT_TITLE, MOUNTING, type MountView } from "@/lib/mount-words";
import { cn } from "@/lib/utils";

const NOTE = "font-sans text-[0.7rem] leading-snug";
const LABEL =
  "font-sans text-[0.625rem] font-bold uppercase tracking-[0.16em] text-on-surface-mid";

// A step moves 0.02 of the marker; the nudge is kept in hundredths (whole
// numbers) and divided once when sent, so it stays on the 0.01 grid.
const STEP = 2;
const BOUND = { dx: 50, dy: 50, size: 30 } as const;
type Axis = keyof typeof BOUND;

const STEPS: {
  key: string;
  axis: Axis;
  by: number;
  Arrow: typeof ArrowUpIcon;
  name: string;
}[] = [
  {
    key: "left",
    axis: "dx",
    by: -STEP,
    Arrow: ArrowLeftIcon,
    name: "Move left",
  },
  { key: "up", axis: "dy", by: -STEP, Arrow: ArrowUpIcon, name: "Move up" },
  {
    key: "down",
    axis: "dy",
    by: STEP,
    Arrow: ArrowDownIcon,
    name: "Move down",
  },
  {
    key: "right",
    axis: "dx",
    by: STEP,
    Arrow: ArrowRightIcon,
    name: "Move right",
  },
];
const SIZES = [
  { key: "smaller", by: -STEP, label: "Smaller" },
  { key: "larger", by: STEP, label: "Larger" },
] as const;
const FRONTS: { key: MountFront; label: string }[] = [
  { key: "nothing", label: "Nothing in front" },
  { key: "covering", label: "Keep what covers the marker" },
];
const LIGHTS: { key: MountLight; label: string }[] = [
  { key: "matched", label: "Match the setting" },
  { key: "photo", label: "As in the photo" },
];

// One of two choices, as Tune's stops are drawn: a label over a group whose
// item that is on takes the primary colour.
function Choice<T extends string>({
  id,
  label,
  value,
  options,
  disabled,
  onChoose,
}: {
  id: string;
  label: string;
  value: T;
  options: { key: T; label: string }[];
  disabled: boolean;
  onChoose: (value: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className={LABEL}>{label}</span>
      <ToggleGroup.Root
        type="single"
        value={value}
        onValueChange={(next) => {
          const option = options.find((o) => o.key === next);
          if (option && option.key !== value) onChoose(option.key);
        }}
        disabled={disabled}
        aria-label={label}
        data-testid={id}
        className="flex flex-wrap gap-1.5"
      >
        {options.map((option) => (
          <ToggleGroup.Item
            key={option.key}
            value={option.key}
            data-testid={`${id}-${option.key}`}
            className={cn(
              "rounded-field px-2.5 py-1 font-sans text-[0.75rem] transition-colors disabled:cursor-not-allowed disabled:opacity-60",
              value === option.key
                ? "bg-primary text-primary-foreground"
                : "bg-secondary text-foreground hover:bg-surface-soft",
            )}
          >
            {option.label}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
    </div>
  );
}

// "Your product on it": under a found setting, the product's own photo laid
// on the marker, free. Every step, and each choice of the front and the
// light, mounts again; the words and the choices come from the board's view.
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
  // Focus lands here once a start is sent: the start button is replaced as
  // the board refreshes.
  const statusRef = useRef<HTMLDivElement>(null);
  const id = `mount-${destinationId}-${slotKey}`;
  const busy = pending || mounting;
  const front = mount.front ?? "nothing";
  const light = mount.light ?? "matched";

  const send = (
    next: {
      nudge: MountView["nudge"];
      front: MountFront;
      light: MountLight;
    },
    from: "start" | "step" = "step",
  ) => {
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
      if ("error" in result) {
        setError(result.error);
        return;
      }
      setError(null);
      if (from === "start") statusRef.current?.focus();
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
  // announced in the live region as the board refreshes into it. Mounting
  // is said in the region; with a start button, which shows it, only to a
  // screen reader, so it is seen once and announced once.
  const intro = mount.state === "ready" ? mount.lines : [];
  const said = mounting
    ? [MOUNTING]
    : mount.state === "ready"
      ? []
      : mount.lines;
  const unseen = mounting && Boolean(mount.start);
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
        ref={statusRef}
        tabIndex={-1}
        aria-live="polite"
        data-testid={`${id}-status`}
        className="flex flex-col gap-1 outline-none"
      >
        {said.map((line) => (
          <p
            key={line}
            className={cn(
              NOTE,
              refused ? "text-fail" : "text-foreground",
              "[overflow-wrap:anywhere]",
              unseen && "sr-only",
            )}
          >
            {line}
          </p>
        ))}
      </div>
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
                <s.Arrow />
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
          {mount.front ? (
            <Choice
              id={`${id}-front`}
              label="In front"
              value={front}
              options={FRONTS}
              disabled={busy}
              onChoose={(next) =>
                send({ nudge: mount.nudge, front: next, light })
              }
            />
          ) : null}
          {mount.light ? (
            <Choice
              id={`${id}-light`}
              label="Light"
              value={light}
              options={LIGHTS}
              disabled={busy}
              onChoose={(next) =>
                send({ nudge: mount.nudge, front, light: next })
              }
            />
          ) : null}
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
            onClick={() => send({ nudge: mount.nudge, front, light }, "start")}
          >
            {mounting ? MOUNTING : mount.start}
          </Button>
        </div>
      ) : null}
      {/* Last, so on a phone the steps stay in view under the take. */}
      {mount.warnings.map((line) => (
        <p
          key={line}
          className={cn(NOTE, "text-prov-brand [overflow-wrap:anywhere]")}
        >
          {line}
        </p>
      ))}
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
