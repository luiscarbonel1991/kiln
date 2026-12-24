"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { applySceneChangeAction } from "@/app/actions/board";
import { TakeButton } from "@/components/projects/slot-tune";
import { Button } from "@/components/ui/button";
import { parseSlotCardId } from "@/domain/plan";
import { frameHref } from "@/lib/ask-frame";
import type { ChangeLine } from "@/lib/scene-change";
import { PROVIDERS_HREF } from "@/lib/setting-words";
import { cn } from "@/lib/utils";
import type { SuggestionView } from "@/server/chat/scene-suggestions";

const NOTE = "font-sans text-[0.75rem] leading-snug";

// What suggest_tuning was asked and answered: the scene, why, the change
// itself, and what it would move when it was suggested.
export interface SuggestedPart {
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
}

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

// One idea an agent had for a scene, to apply with a click. Applying is free
// and is the scene's own controls; only the new take it may lead to costs, at
// the price on its button. `view` is where the idea stands on the server; none
// yet for one suggested in the turn that runs now.
export function SuggestionCard({
  part,
  view,
  disabled,
}: {
  part: SuggestedPart;
  view?: SuggestionView;
  // A turn runs: it may be reading the scene.
  disabled: boolean;
}) {
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const status = useRef<HTMLParagraphElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const project = text(part.input?.project);
  const frame = text(part.input?.frame);
  const ref = frame ? parseSlotCardId(frame) : null;
  if (!project || !frame || !ref) return null;

  const label = text(part.output?.label) ?? frame;
  const suggested = (part.output?.changes ?? []) as ChangeLine[];
  const state = view?.state ?? (applied ? "in-place" : "open");
  const changes = view?.changes.length ? view.changes : suggested;
  const { knobs, place, colour, style } = part.input ?? {};
  const warning = view ? view.warning : text(part.output?.textWarning);
  const apply = () =>
    startTransition(async () => {
      const result = await applySceneChangeAction({
        projectId: project,
        ...ref,
        knobs,
        place,
        colour,
        style,
      });
      setError(result?.error ?? null);
      if (result?.error) {
        alert.current?.focus();
        return;
      }
      setApplied(true);
      status.current?.focus();
    });
  const held = view?.reads === false;
  const idea = changes.map((c) => `${c.what} to ${c.to}`).join(", ");
  const said =
    state === "gone"
      ? "This scene is no longer in the project."
      : state === "blocked"
        ? view?.why
        : state === "open"
          ? null
          : view?.making
            ? "In place. A take is on its way."
            : held
              ? "In place, but the next take does not read it."
              : view?.taken
                ? "In place, and in the scene's last take."
                : "In place. The next take reads it.";

  const editor = held ? (
    <WayOut
      href={`/projects/${project}/editor?card=${encodeURIComponent(frame)}`}
      testId="chat-tuning-editor"
    >
      Open in editor
    </WayOut>
  ) : null;

  return (
    <section
      aria-label={`A suggestion for ${label}: ${idea}`}
      data-testid="chat-tuning"
      data-state={state}
      className="flex w-full flex-col gap-2.5 rounded-render border border-border-soft bg-card p-3"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-sans text-[0.8rem] font-semibold text-foreground">
          {label}
        </span>
        {/* The chat covers the board on a phone: there the scene opens in its
            place. */}
        <SeeScene
          href={frameHref(project, frame, { chat: false })}
          label={label}
          className="lg:hidden"
          testId="chat-tuning-see-alone"
        />
        <SeeScene
          href={frameHref(project, frame)}
          label={label}
          className="hidden lg:inline"
          testId="chat-tuning-see"
        />
      </div>
      <p className="font-sans text-[0.8125rem] leading-snug text-foreground">
        {text(part.input?.why)}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-sans text-[0.78rem]">
        {changes.map((line) => (
          <div key={line.what} className="contents">
            <dt className="text-on-surface-mid">{line.what}</dt>
            <dd className="text-on-surface-mid [overflow-wrap:anywhere]">
              {line.from} <span aria-hidden="true">→</span>
              <span className="sr-only"> to </span>{" "}
              <span className="font-semibold text-foreground">{line.to}</span>
            </dd>
          </div>
        ))}
      </dl>
      {[...(warning ? [warning] : []), ...(view?.notes ?? [])].map((line) => (
        <p key={line} className={cn(NOTE, "text-fail")}>
          {line}
        </p>
      ))}
      {state === "open" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={held ? "outline" : "default"}
            className="self-start"
            disabled={disabled || pending}
            aria-label={`Apply, free: ${idea}`}
            data-testid="chat-tuning-apply"
            onClick={apply}
          >
            {pending ? "Applying…" : "Apply · free"}
          </Button>
          {editor}
        </div>
      ) : null}
      <p
        ref={status}
        tabIndex={-1}
        aria-live="polite"
        data-testid="chat-tuning-status"
        className={cn(
          NOTE,
          "outline-none",
          state === "in-place" && !held
            ? "text-prov-recipe"
            : "text-on-surface-mid",
          !said && "sr-only",
        )}
      >
        {said}
      </p>
      <p
        ref={alert}
        role="alert"
        tabIndex={-1}
        className={cn(NOTE, "text-fail outline-none", !error && "sr-only")}
      >
        {error}
      </p>
      {state === "in-place" ? editor : null}
      {state === "in-place" && view?.offer?.next ? (
        <TakeButton
          projectId={project}
          cardId={frame}
          price={view.offer.next}
          label={view.first ? "Generate this scene" : "Take it again"}
          testId="chat-tuning-take"
          onQueued={() => status.current?.focus()}
        />
      ) : null}
      {state === "in-place" && view?.offer?.refusal ? (
        <p className={cn(NOTE, "text-fail")}>{view.offer.refusal}</p>
      ) : null}
      {state === "in-place" && view?.offer?.providers ? (
        <WayOut href={PROVIDERS_HREF} testId="chat-tuning-providers">
          Open Settings → Providers
        </WayOut>
      ) : null}
    </section>
  );
}

function SeeScene({
  href,
  label,
  className,
  testId,
}: {
  href: string;
  label: string;
  className: string;
  testId: string;
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-label={`See it: ${label}`}
      data-testid={testId}
      className={cn(
        "-my-2 -mr-2 shrink-0 px-2 py-2 font-sans text-[0.75rem] font-semibold text-on-surface-mid hover:text-foreground hover:underline",
        className,
      )}
    >
      See it
    </Link>
  );
}

function WayOut({
  href,
  testId,
  children,
}: {
  href: string;
  testId: string;
  children: string;
}) {
  return (
    <Button
      asChild
      size="sm"
      variant="outline"
      className="self-start rounded-pill"
      data-testid={testId}
    >
      <Link href={href}>{children}</Link>
    </Button>
  );
}
