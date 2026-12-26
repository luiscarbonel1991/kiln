"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import {
  cancelBatchAction,
  enqueueGenerationAction,
} from "@/app/actions/generation";
import { monthFitLine, useMonthFit } from "@/components/projects/month-fit";
import { UpdateProjectButton } from "@/components/projects/product-changed";
import { ACTION } from "@/components/projects/studio-action";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Spinner } from "@/components/ui/icons";
import { PanelButton } from "@/components/ui/panel-button";
import { canAfford, fromMicros } from "@/domain/generation-cost";
import { PROVIDERS_HREF } from "@/lib/setting-words";
import { cn } from "@/lib/utils";
import type { BatchProgress } from "@/server/generation-repository";
import type { MonthLimit } from "@/server/month-limit";

const money = (micros: number) => `$${fromMicros(micros).toFixed(2)}`;

export interface BatchEstimate {
  count: number;
  typicalMicros: number;
  maxMicros: number;
  // Every model the batch runs, with what prices it and its card count.
  models: {
    label: string;
    quality: string | null;
    resolution: string | null;
    count: number;
  }[];
  // Each card with its model and price, as the confirmation lists them; its
  // max counts the dearest model it may move to.
  cards: {
    cardId: string;
    label: string;
    model: string;
    // The models it may move to, in order ("Gemini 3.1 Flash Image").
    fallbacks: string[];
    typicalMicros: number;
    maxMicros: number;
  }[];
  // The models cards may move to along their routes, and how many.
  fallbacks: { label: string; count: number }[];
  // The text model that looks at each scene once it lands, in the estimate.
  look?: { label: string; count: number } | null;
  // A provider the batch uses that may not answer (no key, a failed last
  // call), in a line each. Nothing is switched on its own.
  warnings: string[];
}

// Why the queue would refuse the whole batch; `provider` when a key is why.
export interface BatchRefusal {
  refusal: string;
  provider?: boolean;
}

const STALE_LINE =
  "The product changed since this project started: these scenes would show its earlier version. Update the project first (free)?";

const range = (typical: number, max: number) =>
  money(typical) === money(max)
    ? money(max)
    : `≈ ${money(typical)}–${money(max)}`;

// Generate, beside the project's name (cost before spend, one approval per
// batch): one button for every waiting scene, a confirmation that names every card's model
// and price, the total and the month's limit (its amounts for the owner,
// whether it fits for a member), then the running batch's
// progress with Cancel. Generation runs in the background. When the queue would
// refuse the batch (a retired model, a provider without a key), the panel says
// why instead of offering it.
export function GenerationPanel({
  projectId,
  cardIds,
  estimate: given,
  batch,
  limit,
  mode,
  staleProduct = false,
  composed = 0,
}: {
  projectId: string;
  cardIds: string[];
  estimate: BatchEstimate | BatchRefusal | null;
  batch: BatchProgress | null;
  limit: MonthLimit;
  mode: "live" | "mock";
  // The product changed since the project was built: these scenes would show
  // the earlier version. Said, never blocked (Luis, 2026-10-08).
  staleProduct?: boolean;
  // Frames set to Composed that wait for their first take (waitingComposed):
  // each is made on its own, so the batch says it leaves them out.
  composed?: number;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const estimate = given && "refusal" in given ? null : given;
  const refused = given && "refusal" in given ? given : null;
  const member = limit.whose === "member" && mode === "live" ? limit : null;
  const fit = useMonthFit({
    projectId,
    cardIds,
    enabled: confirming && member !== null && estimate !== null,
  });
  const fits =
    mode === "mock" ||
    (estimate !== null &&
      (limit.whose === "studio"
        ? canAfford({
            spentMicros: limit.spentMicros,
            reservedMicros: limit.reservedMicros,
            requestMicros: estimate.maxMicros,
            capMicros: limit.capMicros,
          })
        : fit === "fits"));

  function generate() {
    if (!estimate) return;
    setError(null);
    startTransition(async () => {
      const result = await enqueueGenerationAction({
        projectId,
        cardIds,
        shownMaxMicros: estimate.maxMicros,
      });
      if ("error" in result) setError(result.error);
      else setConfirming(false);
    });
  }

  const total = batch
    ? batch.queued + batch.running + batch.done + batch.failed + batch.canceled
    : 0;

  const month =
    mode === "mock"
      ? "Mock mode: nothing is paid or counted."
      : limit.whose === "studio"
        ? `This month: ${money(limit.spentMicros)} spent${limit.reservedMicros > 0 ? ` + ${money(limit.reservedMicros)} queued` : ""} of ${money(limit.capMicros)} (this calendar month, UTC).`
        : null;

  return (
    <>
      {batch ? (
        <PanelButton
          title="Generating"
          align="end"
          data-testid="generate-progress"
          className={cn(ACTION, "text-primary")}
          trigger={
            <span>
              <span className="max-sm:sr-only">Generating </span>
              {batch.done + batch.failed} of {total}
            </span>
          }
        >
          <p className="font-sans text-[0.85rem] font-semibold text-foreground">
            {batch.done} of {total} done
            {batch.failed > 0 ? `, ${batch.failed} failed` : ""}
          </p>
          <div className="h-1.5 shrink-0 overflow-hidden rounded-pill bg-surface-soft">
            <div
              className="h-full rounded-pill bg-primary transition-[width]"
              style={{
                width: `${total ? ((batch.done + batch.failed) / total) * 100 : 0}%`,
              }}
            />
          </div>
          <p className="font-sans text-[0.8rem] text-on-surface-mid">
            {batch.running} running, {batch.queued} queued. It goes on in the
            background: you can leave this page.
          </p>
          {batch.queued > 0 ? (
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              data-testid="generate-cancel-queued"
              disabled={pending}
              onClick={() =>
                startTransition(() =>
                  cancelBatchAction({ batchId: batch.batchId }),
                )
              }
            >
              Cancel the {batch.queued} queued
            </Button>
          ) : null}
          {month ? (
            <p className="font-sans text-[0.75rem] text-on-surface-mid">
              {month}
            </p>
          ) : null}
        </PanelButton>
      ) : null}

      {estimate && estimate.count > 0 ? (
        <Button
          data-testid="generate-open"
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
          className="h-10 flex-auto rounded-pill px-4 font-semibold text-[0.85rem] shadow-button studio:flex-none"
        >
          <span>
            Generate {estimate.count}
            <span className="max-sm:hidden">
              {" "}
              scene{estimate.count === 1 ? "" : "s"}
            </span>
          </span>
          <span
            className={cn(
              "font-mono text-[0.68rem] font-normal opacity-90",
              // Beside a running batch a phone has no room for it; the
              // confirmation gives every price.
              batch && "max-sm:hidden",
            )}
          >
            {range(estimate.typicalMicros, estimate.maxMicros)}
          </span>
        </Button>
      ) : refused ? (
        <PanelButton
          title="Why the scenes cannot be generated"
          align="end"
          data-testid="generate-refused"
          className={cn(ACTION, "text-fail hover:text-fail")}
          trigger="Cannot generate yet"
        >
          <p className="font-sans text-[0.85rem] leading-snug text-foreground">
            {refused.refusal}
          </p>
          {refused.provider && limit.whose === "studio" ? (
            <Button
              asChild
              variant="outline"
              size="sm"
              className="self-start rounded-pill"
              data-testid="generate-refused-providers"
            >
              <Link href={PROVIDERS_HREF}>Open Settings → Providers</Link>
            </Button>
          ) : null}
        </PanelButton>
      ) : null}

      {estimate ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          busy={pending}
          testId="generate-confirm"
          title={`Generate ${estimate.count} scene${estimate.count === 1 ? "" : "s"}?`}
        >
          <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto font-sans text-[0.8rem]">
            {estimate.cards.map((c) => (
              <li
                key={c.cardId}
                className="flex items-baseline justify-between gap-3 border-b border-border-soft pb-1"
              >
                <span className="min-w-0 truncate text-foreground">
                  {c.label}
                  <span className="text-on-surface-mid">
                    {" "}
                    — {[c.model, ...c.fallbacks].join(" → ")}
                  </span>
                </span>
                <span className="flex-shrink-0 font-mono text-[0.72rem] text-on-surface-mid">
                  {range(c.typicalMicros, c.maxMicros)}
                </span>
              </li>
            ))}
          </ul>
          {composed > 0 ? (
            <p
              data-testid="generate-composed"
              className="font-sans text-[0.8rem] leading-snug text-on-surface-mid"
            >
              {composed === 1
                ? "1 frame set to Composed is not in this batch: it is made on its own frame."
                : `${composed} frames set to Composed are not in this batch: each is made on its own frame.`}
            </p>
          ) : null}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 font-sans text-sm">
            <dt className="text-on-surface-mid">
              {estimate.models.length === 1 ? "Model" : "Models"}
            </dt>
            <dd className="text-foreground">
              {estimate.models
                .map((m) =>
                  [
                    m.label,
                    m.quality,
                    m.resolution,
                    estimate.models.length > 1 ? `× ${m.count}` : null,
                  ]
                    .filter(Boolean)
                    .join(" "),
                )
                .join("; ")}
            </dd>
            {estimate.fallbacks.length > 0 ? (
              <>
                <dt className="text-on-surface-mid">Fallback</dt>
                <dd
                  className="text-foreground"
                  data-testid="generate-fallbacks"
                >
                  {estimate.fallbacks
                    .map(
                      (f) =>
                        `${f.label} for ${f.count} scene${f.count === 1 ? "" : "s"}`,
                    )
                    .join("; ")}
                  , only if the first model fails
                </dd>
              </>
            ) : null}
            {estimate.look ? (
              <>
                <dt className="text-on-surface-mid">Look</dt>
                <dd className="text-foreground" data-testid="generate-look">
                  {estimate.look.label} looks at{" "}
                  {estimate.look.count === 1
                    ? "the scene"
                    : `each of ${estimate.look.count} scenes`}{" "}
                  for anything impossible, in the estimate
                </dd>
              </>
            ) : null}
            <dt className="text-on-surface-mid">Estimated</dt>
            <dd className="text-foreground">
              {money(estimate.typicalMicros)} typical, at most{" "}
              {money(estimate.maxMicros)}
              {estimate.fallbacks.length > 0
                ? " (the dearest model each scene may run on)"
                : ""}
            </dd>
            <dt className="text-on-surface-mid">This month</dt>
            <dd
              data-testid="generate-month"
              className={cn(
                // A member's answer may take two lines at 390 px: the row keeps
                // them from "checking" on, so the dialog does not move.
                member && "min-h-[2lh] sm:min-h-0",
                member && fit !== "fits" && fit !== "checking"
                  ? "text-fail"
                  : "text-foreground",
              )}
            >
              {mode === "mock"
                ? "mock mode, not counted"
                : limit.whose === "studio"
                  ? `${money(limit.spentMicros + limit.reservedMicros)} of ${money(limit.capMicros)} used`
                  : monthFitLine(fit, limit.ask)}
            </dd>
          </dl>
          <p className="font-sans text-[0.8rem] leading-snug text-on-surface-mid">
            Kiln runs them in the background; you can leave this page. A call
            the provider refuses is not paid; it is tried once more, or moves to
            the next model of its route when fallback is on. One that times out
            may have been charged: Kiln counts it at its estimate and never
            tries it again, so a scene is paid for once at most. The cost is
            measured from what each provider reports.
          </p>
          {staleProduct ? (
            <div className="flex flex-col gap-2 rounded-field bg-prov-brand/10 px-3 py-2.5">
              <p className="font-sans text-[0.78rem] leading-snug text-foreground">
                {STALE_LINE}
              </p>
              <UpdateProjectButton
                projectId={projectId}
                size="xs"
                onUpdated={() => setConfirming(false)}
              />
            </div>
          ) : null}
          {estimate.warnings.map((w) => (
            <p key={w} className="font-mono text-[0.7rem] text-fail">
              {w}
            </p>
          ))}
          {!fits && !member ? (
            <p className="font-mono text-[0.7rem] text-fail">
              This batch would go over the monthly cap.
            </p>
          ) : null}
          <p
            key="alert"
            role="alert"
            className="font-sans text-[0.8rem] text-fail"
          >
            {error}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              data-testid="generate-confirm-cancel"
              disabled={pending}
              onClick={() => setConfirming(false)}
            >
              Not now
            </Button>
            <Button
              data-testid="generate-confirm-go"
              disabled={pending || !fits}
              onClick={generate}
              className="font-semibold shadow-button"
            >
              {pending ? <Spinner /> : null}
              Generate {estimate.count}
            </Button>
          </div>
        </ConfirmDialog>
      ) : confirming && error ? (
        // The refusal left nothing to generate once the board caught up: the
        // same dialog stays, its alert by its key, to say why.
        <ConfirmDialog
          open
          onOpenChange={setConfirming}
          testId="generate-confirm"
          title="Nothing to generate now"
        >
          <p
            key="alert"
            role="alert"
            className="font-sans text-[0.8rem] text-fail"
          >
            {error}
          </p>
          <Button
            variant="outline"
            className="self-end"
            data-testid="generate-confirm-close"
            onClick={() => setConfirming(false)}
          >
            Close
          </Button>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
