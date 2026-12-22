"use client";

import { Loader2, Plus } from "lucide-react";
import { useState, useTransition } from "react";
import {
  addVideoAction,
  makeStillsVideoAction,
  setVideoChoiceAction,
} from "@/app/actions/board";
import { enqueueGenerationAction } from "@/app/actions/generation";
import type {
  ModelValue,
  ProviderNote,
} from "@/components/models/model-choice";
import { ControlRow } from "@/components/projects/control-row";
import { monthFitLine, useMonthFit } from "@/components/projects/month-fit";
import { SlotModel } from "@/components/projects/slot-model";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { OptionSelect } from "@/components/ui/option-select";
import { canAfford, toMicros } from "@/domain/generation-cost";
import { modelLabel } from "@/domain/model-defaults";
import { type Route, videoTakeEstimate } from "@/domain/model-routing";
import type { VideoSettings } from "@/domain/plan";
import {
  VIDEO_MOTIONS,
  type VideoChoice,
  type VideoMotion,
  type VideoOrientation,
  type VideoSeconds,
} from "@/domain/video";
import { cn } from "@/lib/utils";

const money = (usd: number) => `$${usd.toFixed(2)}`;

const ORIENTATIONS: { value: VideoOrientation; label: string }[] = [
  { value: "portrait", label: "Vertical 9:16" },
  { value: "landscape", label: "Landscape 16:9" },
];

// A video slot's choices: the model and its resolution, the start frame among
// the approved scenes, the motion, the length the model and the destination
// accept, the orientation. Making it (VideoMake) opens one confirmation
// with the model, its pinned price and the month's limit (its amounts for the
// owner, whether it fits for a member), then queues this
// card alone (the queue re-derives the request and refuses if its price is
// higher than the one shown).
export function VideoControls({
  projectId,
  destinationId,
  slotKey,
  cardId,
  model,
  notes,
  settings,
  scenes,
  busy,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  cardId: string;
  model: ModelValue;
  notes: ProviderNote[];
  settings: VideoSettings;
  scenes: { key: string; label: string }[];
  busy: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const choose = (choice: VideoChoice) =>
    startTransition(() =>
      setVideoChoiceAction({ projectId, destinationId, slotKey, choice }),
    );
  const pill = (active: boolean) =>
    `rounded-pill border px-2.5 py-0.5 font-sans text-[0.78rem] transition-colors disabled:opacity-50 ${
      active
        ? "border-primary bg-primary text-primary-foreground"
        : "border-border-soft bg-secondary text-foreground hover:border-primary"
    }`;
  return (
    <div className="flex w-full flex-col gap-2.5">
      <ControlRow label="Made with">
        <fieldset className="flex flex-wrap gap-1">
          <legend className="sr-only">Who makes the video</legend>
          <button
            type="button"
            aria-pressed={!settings.stills}
            data-testid={`video-${destinationId}-${slotKey}-by-model`}
            disabled={pending || busy}
            onClick={() => choose({ stills: false })}
            className={pill(!settings.stills)}
          >
            A model
          </button>
          <button
            type="button"
            aria-pressed={settings.stills}
            data-testid={`video-${destinationId}-${slotKey}-stills`}
            disabled={pending || busy}
            onClick={() => choose({ stills: true })}
            className={pill(settings.stills)}
          >
            Stills in motion · free
          </button>
        </fieldset>
      </ControlRow>
      {settings.stills ? null : (
        <ControlRow label="Model" top>
          <SlotModel
            projectId={projectId}
            cardId={cardId}
            kind="video"
            value={model}
            notes={notes}
            disabled={pending || busy}
          />
        </ControlRow>
      )}
      <ControlRow label="Starts from">
        <OptionSelect
          aria-label="Starts from"
          data-testid={`video-${destinationId}-${slotKey}-starts-from`}
          value={settings.from ?? ""}
          placeholder={
            scenes.length === 0 ? "Approve a scene first" : "Pick a scene"
          }
          disabled={pending || busy || scenes.length === 0}
          onChange={(from) => choose({ from })}
          options={scenes.map((s) => ({ value: s.key, label: s.label }))}
        />
      </ControlRow>
      {settings.stills ? null : (
        <ControlRow label="Motion">
          <OptionSelect
            aria-label="Motion"
            data-testid={`video-${destinationId}-${slotKey}-motion`}
            value={settings.motion}
            disabled={pending || busy}
            onChange={(motion) => choose({ motion })}
            options={Object.entries(VIDEO_MOTIONS).map(([key, m]) => ({
              value: key as VideoMotion,
              label: m.label,
            }))}
          />
        </ControlRow>
      )}
      <ControlRow label="Length">
        <OptionSelect
          aria-label="Length"
          data-testid={`video-${destinationId}-${slotKey}-length`}
          value={String(settings.seconds)}
          disabled={pending || busy}
          onChange={(s) => choose({ seconds: Number(s) as VideoSeconds })}
          options={settings.allowed.map((s) => ({
            value: String(s),
            label: `${s} s`,
          }))}
        />
      </ControlRow>
      <ControlRow label="Orientation">
        <OptionSelect
          aria-label="Orientation"
          data-testid={`video-${destinationId}-${slotKey}-orientation`}
          value={settings.orientation}
          disabled={pending || busy}
          onChange={(orientation) => choose({ orientation })}
          options={ORIENTATIONS}
        />
      </ControlRow>
    </div>
  );
}

// The video's one next step: making it, by a model at its price or free from
// stills, or why it cannot be made yet.
export function VideoMake({
  projectId,
  destinationId,
  slotKey,
  cardId,
  model,
  settings,
  scenes,
  busy,
  rendered,
  month,
  route = null,
  blocked = null,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  cardId: string;
  model: ModelValue;
  settings: VideoSettings;
  scenes: { key: string; label: string }[];
  busy: boolean;
  rendered: boolean;
  // The owner's line of this month's amounts (or mock mode's), or, for a
  // member, whom to ask: they read only whether the video fits.
  month:
    | {
        line: string;
        studio?: {
          spentMicros: number;
          reservedMicros: number;
          capMicros: number;
        };
      }
    | { ask: string };
  // The video route's models that may run here: the price is the dearest.
  route?: Route | null;
  // Why the model's provider cannot take a paid call now (providerBlock).
  blocked?: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const usd = videoTakeEstimate(model, settings.seconds, route);
  const ask = "ask" in month ? month.ask : null;
  // The owner reads the amounts, so the video's fit is worked out here, as
  // the Generate panel does; the queue checks again when it is sent.
  const overCap =
    "studio" in month &&
    month.studio !== undefined &&
    usd !== null &&
    !canAfford({ ...month.studio, requestMicros: toMicros(usd) });
  const fit = useMonthFit({
    projectId,
    cardIds: [cardId],
    enabled: confirming && ask !== null && usd !== null,
  });
  const generate = () =>
    startTransition(async () => {
      setError(null);
      const result = await enqueueGenerationAction({
        projectId,
        cardIds: [cardId],
        ...(usd === null ? {} : { shownMaxMicros: toMicros(usd) }),
      });
      if ("error" in result) setError(result.error);
      setConfirming(false);
    });
  // Stills in motion: Kiln makes it now, free, from the approved scenes.
  const makeStills = () =>
    startTransition(async () => {
      setError(null);
      const result = await makeStillsVideoAction({
        projectId,
        destinationId,
        slotKey,
      });
      if (result?.error) setError(result.error);
    });
  const frameLabel =
    scenes.find((s) => s.key === settings.from)?.label ?? "an approved scene";
  if (!settings.startFrame) {
    return (
      <p className="font-sans text-[0.78rem] leading-snug text-on-surface-mid">
        {scenes.length === 0
          ? "Approve one of the scenes first: the video starts from it."
          : "Pick the scene it starts from."}
      </p>
    );
  }
  return (
    <div className="flex w-full flex-col gap-2">
      {settings.stills ? (
        <>
          <Button
            variant={rendered ? "outline" : "default"}
            size="lg"
            className="rounded-pill font-semibold"
            data-testid={`video-${destinationId}-${slotKey}-make-stills`}
            disabled={pending || busy || !settings.startFrame}
            onClick={makeStills}
          >
            {pending ? <Loader2 className="animate-spin" /> : null}
            {rendered ? "Make it again · free" : "Make the video · free"}
          </Button>
          <span className="font-sans text-[0.75rem] leading-snug text-on-surface-mid">
            Kiln shows each approved scene with a slow zoom and slides to the
            next, starting from {frameLabel}: no model, no audio, nothing paid.
          </span>
        </>
      ) : null}
      <Button
        hidden={settings.stills}
        variant={rendered ? "outline" : "default"}
        size="lg"
        className="rounded-pill font-semibold"
        data-testid={`video-${destinationId}-${slotKey}-generate`}
        disabled={
          pending ||
          busy ||
          !settings.startFrame ||
          usd === null ||
          blocked !== null
        }
        title={blocked ?? undefined}
        onClick={() => setConfirming(true)}
      >
        {pending ? <Loader2 className="animate-spin" /> : null}
        {rendered ? "Make it again" : "Generate the video"}
        {usd === null ? "" : ` · ${money(usd)}`}
      </Button>
      {blocked && !settings.stills ? (
        <span
          data-testid={`video-${destinationId}-${slotKey}-blocked`}
          className="font-sans text-[0.75rem] leading-snug text-fail"
        >
          {blocked}
        </span>
      ) : null}
      <p role="alert" className="font-sans text-[0.75rem] text-fail">
        {error}
      </p>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        busy={pending}
        testId="video-confirm"
        title="Generate the video?"
      >
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 font-sans text-sm">
          <dt className="text-on-surface-mid">Starts from</dt>
          <dd className="text-foreground">{frameLabel} (approved)</dd>
          <dt className="text-on-surface-mid">Motion</dt>
          <dd className="text-foreground">
            {VIDEO_MOTIONS[settings.motion].label}, {settings.seconds} s,{" "}
            {settings.orientation === "landscape"
              ? "landscape 16:9"
              : "vertical 9:16"}
          </dd>
          <dt className="text-on-surface-mid">Model</dt>
          <dd className="text-foreground">
            {modelLabel(model)}
            {model.resolution ? `, ${model.resolution}` : ""}
          </dd>
          <dt className="text-on-surface-mid">Estimated</dt>
          <dd className="text-foreground">
            {usd === null ? "no pinned price" : money(usd)} (priced by the
            second; Kiln records what the clip used)
          </dd>
          <dt className="text-on-surface-mid">This month</dt>
          <dd
            data-testid="video-confirm-month"
            className={cn(
              // A member's answer may take two lines at 390 px: the row keeps
              // them from "checking" on, so the dialog does not move.
              ask !== null && "min-h-[2lh] sm:min-h-0",
              ask !== null && fit !== "fits" && fit !== "checking"
                ? "text-fail"
                : "text-foreground",
            )}
          >
            {"line" in month ? month.line : monthFitLine(fit, month.ask)}
          </dd>
        </dl>
        <p className="font-sans text-[0.8rem] leading-snug text-on-surface-mid">
          Kiln animates the approved scene in the background; the product stays
          exactly as photographed. A render that fails is never paid twice.
        </p>
        {overCap ? (
          <p
            className="font-mono text-[0.7rem] text-fail"
            data-testid="video-confirm-over-cap"
          >
            This video would go over the monthly cap.
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            data-testid="video-confirm-cancel"
            disabled={pending}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="video-confirm-generate"
            disabled={pending || overCap || (ask !== null && fit !== "fits")}
            onClick={generate}
          >
            {pending ? <Loader2 className="animate-spin" /> : null}
            Generate · {usd === null ? "" : money(usd)}
          </Button>
        </div>
      </ConfirmDialog>
    </div>
  );
}

// For a project made before video: add the destination's video slot.
export function AddVideoButton({
  projectId,
  destinationId,
}: {
  projectId: string;
  destinationId: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        data-testid={`video-${destinationId}-add`}
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await addVideoAction({ projectId, destinationId });
            setError(result.error ?? null);
          })
        }
      >
        {pending ? <Loader2 className="animate-spin" /> : <Plus />}
        Add video
      </Button>
      <span role="alert" className="font-sans text-[0.75rem] text-fail">
        {error}
      </span>
    </span>
  );
}
