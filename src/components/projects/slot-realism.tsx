"use client";

import { ToggleGroup } from "radix-ui";
import { useRef, useState, useTransition } from "react";
import { setFrameRealismAction } from "@/app/actions/frame-realism";
import { ControlRow } from "@/components/projects/control-row";
import { useSlotPanel } from "@/components/projects/slot-panel-state";
import { Button } from "@/components/ui/button";
import type { Realism } from "@/domain/plan";
import { REALISM_LABEL, type RealismDial } from "@/lib/realism-words";
import { cn } from "@/lib/utils";

const CHOICES: Realism[] = ["composed", "generated"];

// How a scene's next take is made: the maker's own photo on a generated
// scene, or drawn by the model. Free, and never a change to the take on show.
export function SlotRealism({
  projectId,
  destinationId,
  slotKey,
  dial,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  dial: RealismDial;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // What "Use on every frame" set. Said once the board shows it, and only for
  // as long as this frame still follows the project there.
  const [done, setDone] = useState<Realism | null>(null);
  const panel = useSlotPanel();
  const statusRef = useRef<HTMLDivElement>(null);
  const id = `realism-${destinationId}-${slotKey}`;
  // The server refuses a project set to what its product cannot do.
  const everywhere =
    dial.own !== null && (dial.composable || dial.value === "generated");

  const everyone =
    done !== null && dial.own === null && dial.value === done
      ? `Every frame without its own choice now uses ${REALISM_LABEL[done]}.`
      : null;

  // While it waits the controls ignore a click rather than go disabled,
  // which would drop the focus.
  const turn = (realism: Realism, all: boolean) => {
    if (pending) return;
    setDone(null);
    panel?.setOvertaken(false);
    startTransition(async () => {
      const result = await setFrameRealismAction({
        projectId,
        destinationId,
        slotKey,
        realism,
        everywhere: all,
      });
      setError(result?.error ?? null);
      if (result?.error || !all) return;
      setDone(realism);
      statusRef.current?.focus();
    });
  };

  return (
    <ControlRow
      label="Realism"
      note={
        <div className="flex flex-col items-start gap-1.5">
          <div
            ref={statusRef}
            tabIndex={-1}
            aria-live="polite"
            data-testid={`${id}-status`}
            className="flex flex-col gap-1 outline-none"
          >
            <p id={`${id}-why`}>{dial.line}</p>
            {[dial.next, dial.own, everyone].map((line) =>
              line ? <p key={line}>{line}</p> : null,
            )}
          </div>
          {everywhere ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`${id}-everywhere`}
              aria-disabled={pending}
              onClick={() => turn(dial.value, true)}
              className={cn(
                "rounded-pill text-foreground",
                pending && "opacity-60",
              )}
            >
              Use on every frame
            </Button>
          ) : null}
          <p role="alert" data-testid={`${id}-alert`} className="text-fail">
            {error}
          </p>
        </div>
      }
    >
      <ToggleGroup.Root
        type="single"
        value={dial.value}
        onValueChange={(next) => {
          const choice = CHOICES.find((c) => c === next);
          if (choice && choice !== dial.value) turn(choice, false);
        }}
        aria-label="Realism"
        aria-busy={pending}
        data-testid={id}
        className={cn("flex gap-1.5", pending && "opacity-60")}
      >
        {CHOICES.map((choice) => (
          <ToggleGroup.Item
            key={choice}
            value={choice}
            disabled={choice === "composed" && !dial.composable}
            aria-describedby={
              choice === "composed" && !dial.composable
                ? `${id}-why`
                : undefined
            }
            data-testid={`${id}-${choice}`}
            className={cn(
              "rounded-field border px-2.5 py-1.5 font-sans text-[0.75rem] transition-colors disabled:cursor-not-allowed disabled:opacity-60",
              dial.value === choice
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-secondary text-foreground hover:bg-surface-soft",
            )}
          >
            {REALISM_LABEL[choice]}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
    </ControlRow>
  );
}
