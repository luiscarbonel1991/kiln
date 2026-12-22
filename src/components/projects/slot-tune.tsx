"use client";

import { type ReactNode, useState, useTransition } from "react";
import {
  setSlotKnobAction,
  setSlotLookAction,
  setSlotPlaceAction,
} from "@/app/actions/board";
import { enqueueGenerationAction } from "@/app/actions/generation";
import { ControlRow } from "@/components/projects/control-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { toMicros } from "@/domain/generation-cost";
import type { KnobChoice } from "@/domain/scene-knobs";
import type { TuneKnob, TuneLookOption, TuneView } from "@/lib/slot-tune";
import { cn } from "@/lib/utils";

const NOTE = "font-sans text-[0.75rem] leading-snug";
const DIRECTION_LABEL = {
  scene: "Scene",
  composition: "Composition",
  lighting: "Lighting",
} as const;

interface SlotRef {
  projectId: string;
  destinationId: string;
  slotKey: string;
}

// A scene's direction beside its print: its colour and style, its knobs, its
// place, what may be off about the take, and what the model reads. Every
// change is free and writes the direction again at once; only a take costs
// (TakeButton). What is off is a reason that moves a knob: the reason is the
// next instruction, nobody rewrites a prompt.
export function SlotTune({
  projectId,
  destinationId,
  slotKey,
  tune,
  children,
}: SlotRef & {
  tune: TuneView;
  // The scene's other choices (its model, its setting), after its knobs.
  children?: ReactNode;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const slot = { projectId, destinationId, slotKey };
  const id = `tune-${destinationId}-${slotKey}`;
  const run = (action: () => Promise<{ error?: string } | undefined>) =>
    startTransition(async () => {
      const result = await action();
      setError(result?.error ?? null);
    });
  // A reason names what was off, so Kiln can learn the maker's taste.
  const set = (choice: KnobChoice, reason?: string) =>
    run(() =>
      setSlotKnobAction({ ...slot, choice, ...(reason ? { reason } : {}) }),
    );
  // Its own colour and style, or the project's again (null).
  const relook = (change: { colour?: string | null; style?: string | null }) =>
    run(() => setSlotLookAction({ ...slot, ...change }));
  const disabled = pending || tune.locked !== null;
  return (
    <div className="flex flex-col gap-2.5">
      {tune.locked ? (
        <p className={cn(NOTE, "text-prov-brand")}>{tune.locked}</p>
      ) : null}
      {tune.look?.refused ? (
        <p className={cn(NOTE, "text-on-surface-mid")}>{tune.look.refused}</p>
      ) : tune.look ? (
        <>
          <LookRow
            label="Colour"
            testId={`${id}-look-colour`}
            options={tune.look.colours}
            value={tune.look.colour}
            disabled={disabled}
            onPick={(colour) => relook({ colour })}
          />
          {tune.look.styles.length > 0 ? (
            <LookRow
              label="Style"
              testId={`${id}-look-style`}
              options={tune.look.styles}
              value={tune.look.style}
              disabled={disabled}
              onPick={(style) => relook({ style })}
            />
          ) : null}
        </>
      ) : null}
      {tune.knobs.map((knob) => (
        <ControlRow
          key={knob.key}
          label={knob.label}
          note={
            <KnobNote
              knob={knob}
              startsFrom={knob.key === "camera" ? tune.startsFrom : null}
              testId={id}
              disabled={disabled}
              onReset={() => set({ knob: knob.key, stop: null } as KnobChoice)}
            />
          }
        >
          <OptionSelect
            aria-label={knob.label}
            data-testid={`${id}-${knob.key}`}
            value={knob.stop}
            disabled={disabled}
            onChange={(stop) => {
              if (stop !== knob.stop) {
                set({ knob: knob.key, stop } as KnobChoice);
              }
            }}
            options={knob.stops.map((s) => ({
              value: s.key,
              label: s.label,
              hint: s.hint,
            }))}
          />
        </ControlRow>
      ))}
      {tune.place ? (
        <PlaceRow
          place={tune.place}
          disabled={disabled}
          testId={`${id}-place`}
          onPlace={(place) => run(() => setSlotPlaceAction({ ...slot, place }))}
        />
      ) : null}
      {children}
      {tune.inert.prompt ? (
        <p className={cn(NOTE, "text-fail")}>
          This scene runs its own prompt from the editor; these choices reach it
          once that prompt is cleared.
        </p>
      ) : null}
      {tune.inert.fields.length > 0 ? (
        <p className={cn(NOTE, "text-fail")}>
          Written in the editor:{" "}
          {tune.inert.fields
            .map((f) => DIRECTION_LABEL[f].toLowerCase())
            .join(", ")}
          . These choices leave it as written.
        </p>
      ) : null}
      {tune.reasons.length > 0 ? (
        <div className="flex flex-col gap-2 border-border-soft border-t pt-3">
          <span className="font-sans text-[0.8rem] font-semibold text-foreground">
            What's off?
          </span>
          <div className="flex flex-wrap gap-1.5">
            {tune.reasons.map((reason) => (
              <button
                key={reason.key}
                type="button"
                data-testid={`${id}-reason-${reason.key}`}
                disabled={disabled}
                onClick={() => set(reason.move, reason.key)}
                title={
                  reason.suggested
                    ? "Kiln's check read the take's text too small to read at a glance."
                    : undefined
                }
                className={cn(
                  "rounded-pill border bg-secondary px-3 py-1 font-sans text-xs text-foreground transition-colors hover:border-primary disabled:opacity-60",
                  reason.suggested ? "border-fail" : "border-border-soft",
                )}
              >
                {reason.label}
                {reason.suggested ? (
                  <span className="text-prov-local"> · Kiln's check</span>
                ) : null}
              </button>
            ))}
          </div>
          <span className={cn(NOTE, "text-on-surface-mid")}>
            Each moves a choice above, free. The next take reads it.
          </span>
        </div>
      ) : null}
      {tune.reads ? <Reads tune={tune} testId={id} /> : null}
      {tune.error ? (
        <p className={cn(NOTE, "text-fail [overflow-wrap:anywhere]")}>
          Last take failed: {tune.error}
        </p>
      ) : null}
      <p role="alert" className={cn(NOTE, "text-fail")}>
        {error}
      </p>
    </div>
  );
}

// Whose choice a knob's stop is, when it is not the scene's own default.
function KnobNote({
  knob,
  startsFrom,
  testId,
  disabled,
  onReset,
}: {
  knob: TuneKnob;
  startsFrom: TuneView["startsFrom"];
  testId: string;
  disabled: boolean;
  onReset: () => void;
}) {
  const whose = knob.chosen
    ? "Your choice."
    : knob.learned
      ? "From a lesson you kept."
      : knob.picked
        ? "Kiln's pick, for the view from above."
        : null;
  if (!whose && !startsFrom) return null;
  return (
    <>
      {whose}
      {knob.chosen ? (
        <>
          {" "}
          <button
            type="button"
            aria-label={`Reset ${knob.label}`}
            data-testid={`${testId}-${knob.key}-reset`}
            disabled={disabled}
            onClick={onReset}
            className="font-semibold text-primary hover:underline disabled:opacity-60"
          >
            Reset
          </button>
        </>
      ) : null}
      {startsFrom ? (
        <span
          data-testid={`${testId}-starts-from`}
          className="block text-prov-recipe"
        >
          {startsFrom === "above"
            ? "Starts from Kiln's view of the product from a little above, so the part lying flat shows."
            : "Starts from the front view."}
        </span>
      ) : null}
    </>
  );
}

function LookRow({
  label,
  options,
  value,
  disabled,
  testId,
  onPick,
}: {
  label: string;
  options: TuneLookOption[];
  value: string | null;
  disabled: boolean;
  testId: string;
  onPick: (key: string | null) => void;
}) {
  const warning = options.find((o) => o.key === value)?.warning;
  return (
    <ControlRow
      label={label}
      note={warning ? <span className="text-fail">{warning}</span> : null}
    >
      <OptionSelect
        aria-label={label}
        data-testid={testId}
        value={value ?? ""}
        disabled={disabled}
        onChange={(key) => onPick(key || null)}
        options={options.map((o) => ({
          value: o.key ?? "",
          label: o.label,
          swatch: o.face,
          hint: o.refused,
          disabled: o.refused !== undefined,
        }))}
      />
    </ControlRow>
  );
}

const OTHER = "__other__";

// Where the scene stands: the product's places in order (the default), one
// of them, a place a market brief note suggests, or one typed here.
function PlaceRow({
  place,
  disabled,
  testId,
  onPlace,
}: {
  place: NonNullable<TuneView["place"]>;
  disabled: boolean;
  testId: string;
  onPlace: (place: string | null) => void;
}) {
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const options = [
    ...new Map(place.options.map((o) => [o.place.toLowerCase(), o])).values(),
  ];
  const own =
    place.own && !options.some((o) => o.place === place.own)
      ? [{ value: place.own, label: place.own, detail: "yours" }]
      : [];
  return (
    <ControlRow
      label="Place"
      note={
        typing ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!typed.trim()) return;
              onPlace(typed.trim());
              setTyped("");
              setTyping(false);
            }}
          >
            <Input
              autoFocus
              aria-label="Another place"
              data-testid={`${testId}-other`}
              value={typed}
              maxLength={160}
              disabled={disabled}
              placeholder="on a walnut desk"
              onChange={(e) => setTyped(e.target.value)}
              className="h-8 min-w-0 flex-1 rounded-field"
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              data-testid={`${testId}-other-use`}
              disabled={disabled || !typed.trim()}
            >
              Use
            </Button>
          </form>
        ) : place.putsInPlace && place.own === null ? (
          "A place puts the product in it, off its plain backdrop."
        ) : null
      }
    >
      <OptionSelect
        aria-label="Place"
        data-testid={testId}
        value={typing ? OTHER : (place.own ?? "")}
        disabled={disabled}
        onChange={(next) => {
          setTyping(next === OTHER);
          if (next !== OTHER) onPlace(next || null);
        }}
        options={[
          { value: "", label: "The product's places, in order" },
          ...options.map((o) => ({
            value: o.place,
            label: o.place,
            detail: o.from === "brief" ? "from the brief" : undefined,
          })),
          ...own,
          { value: OTHER, label: "Another place…" },
        ]}
      />
    </ControlRow>
  );
}

// The direction as the model reads it, for who wants to look.
function Reads({ tune, testId }: { tune: TuneView; testId: string }) {
  const { reads, prompt } = tune;
  if (!reads) return null;
  const TERM = "font-sans text-[0.72rem] font-semibold text-on-surface-mid";
  const TEXT =
    "whitespace-pre-wrap font-mono text-[0.68rem] leading-relaxed text-foreground [overflow-wrap:anywhere]";
  return (
    <details>
      <summary
        data-testid={`${testId}-reads`}
        className="cursor-pointer font-sans text-[0.8rem] font-semibold text-on-surface-mid hover:text-foreground"
      >
        What the model reads
      </summary>
      <dl className="mt-2 flex flex-col gap-2">
        {(["scene", "composition", "lighting"] as const).map((f) => (
          <div key={f}>
            <dt className={TERM}>{DIRECTION_LABEL[f]}</dt>
            <dd className={TEXT}>{reads[f]}</dd>
          </div>
        ))}
        {prompt ? (
          <>
            <div>
              <dt className={TERM}>The whole prompt</dt>
              <dd data-testid={`${testId}-prompt`} className={TEXT}>
                {prompt.text}
              </dd>
            </div>
            {prompt.negative ? (
              <div>
                <dt className={TERM}>Never</dt>
                <dd className={TEXT}>{prompt.negative}</dd>
              </div>
            ) : null}
            <div>
              <dt className={TERM}>Images</dt>
              <dd className={TEXT}>
                the reference
                {prompt.images > 0
                  ? ` and ${prompt.images} more (the material sample and views, in the order the prompt names them)`
                  : " alone"}
              </dd>
            </div>
          </>
        ) : null}
      </dl>
    </details>
  );
}

const usd = (n: number) => (n > 0 && n < 0.01 ? n.toFixed(3) : n.toFixed(2));

// One take of this scene, its price on the button: the queue refuses if its
// own is higher. `test` is a low-quality take, never approved.
export function TakeButton({
  projectId,
  cardId,
  price,
  label,
  test = false,
  variant = "outline",
  className,
  testId,
}: {
  projectId: string;
  cardId: string;
  price: { typical: number; max: number };
  label: string;
  test?: boolean;
  variant?: "default" | "outline" | "accent";
  className?: string;
  testId: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const take = () =>
    startTransition(async () => {
      const result = await enqueueGenerationAction({
        projectId,
        cardIds: [cardId],
        ...(test ? { test: true } : {}),
        shownMaxMicros: toMicros(price.max),
      });
      setError("error" in result ? result.error : null);
    });
  const [low, high] = [usd(price.typical), usd(price.max)];
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Button
        type="button"
        size={test ? "sm" : "lg"}
        variant={variant === "accent" ? "outline" : variant}
        data-testid={testId}
        disabled={pending}
        onClick={take}
        className={cn(
          "rounded-pill font-semibold",
          variant === "accent" &&
            "border-primary bg-transparent text-primary hover:bg-primary/5 hover:text-primary",
          className,
        )}
      >
        {pending ? "Queuing…" : label}
        <span className="font-mono text-[0.68rem] font-normal opacity-85">
          ≈ ${low === high ? low : `${low}–${high}`}
        </span>
      </Button>
      <p role="alert" className={cn(NOTE, "text-fail")}>
        {error}
      </p>
    </div>
  );
}
