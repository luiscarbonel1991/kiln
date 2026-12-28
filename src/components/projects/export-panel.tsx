import Link from "next/link";
import { ExportPanel } from "@/components/projects/board-actions";
import type { BoardSlot } from "@/components/projects/project-board";
import { ACTION } from "@/components/projects/studio-action";
import type { DestinationProfile } from "@/domain/destination";
import type { MockFrame } from "@/domain/mock-take";
import { deliveryBlockers, type PlanDestination } from "@/domain/plan";
import type { DestinationCost } from "@/domain/project-cost";
import { money } from "@/lib/frame-cost";
import { plural } from "@/lib/plural";

// Why a destination cannot be exported yet, in a line; null when it can.
function deliveryBlocker(
  plan: PlanDestination,
  slots: BoardSlot[],
): string | null {
  const cards = new Map(slots.map((s) => [s.slot.key, s.card]));
  const { notReady } = deliveryBlockers(plan, (key) => cards.get(key));
  if (notReady.length > 0) {
    return `Approve ${notReady.length === 1 ? "1 scene" : `${notReady.length} scenes`} to export: ${notReady.join(", ")}.`;
  }
  return null;
}

// How a destination's frames stand, counted once: a video is approved like a
// scene, so it counts with them; a delivered frame still counts as what it
// was before delivery.
export function standing(slots: BoardSlot[]) {
  const count = (state: BoardSlot["view"]["state"]) =>
    slots.filter((s) => s.view.state === state).length;
  const on = slots.filter((s) => !s.slot.off);
  const made = on.filter(
    (s) => s.slot.fill === "scene" || s.slot.fill === "video",
  );
  const done = (s: BoardSlot) =>
    s.view.state === "approved" || s.view.state === "delivered";
  return {
    on: on.length,
    off: slots.length - on.length,
    ready:
      count("exact") + count("kept") + count("approved") + count("delivered"),
    delivered: count("delivered"),
    kept: count("kept"),
    exact: on.filter(
      (s) =>
        s.slot.fill === "exact" &&
        (s.view.state === "exact" || s.view.state === "delivered"),
    ).length,
    made: made.length,
    approved: made.filter(done).length,
    shared: on.filter((s) => s.slot.fill === "shared").length,
    toReview: count("to-review"),
    failed: on.filter((s) => s.view.failed).length,
    waiting: on.filter((s) => s.view.state === "queued" && !s.view.inBatch)
      .length,
    generating: on.filter(
      (s) =>
        s.view.state === "generating" ||
        s.view.state === "retrying" ||
        s.view.state === "mounting" ||
        (s.view.state === "queued" && s.view.inBatch),
    ).length,
  };
}

// Where a destination goes next: its export, with what is in it and what
// still holds it, and its Etsy draft when it takes one.
export function DestinationActions({
  projectId,
  plan,
  destination,
  slots,
  cost,
  approvedEarlier,
  mocks,
  listingId,
}: {
  projectId: string;
  plan: PlanDestination;
  destination: DestinationProfile;
  slots: BoardSlot[];
  // What its frames cost; null when nothing is paid or counted.
  cost: DestinationCost | null;
  // Approved scenes that show an earlier version of the product.
  approvedEarlier: number;
  // On a live run, its frames a mock run made.
  mocks: MockFrame[];
  // The last Etsy draft Kiln made from it.
  listingId: number | undefined;
}) {
  const s = standing(slots);
  const drafts = destination.delivery.mode === "draft-api" && destination.text;
  return (
    <>
      {drafts ? (
        // Below the studio's width it is in the Export panel instead.
        <div className="hidden studio:block">
          <Link
            href={`/shops/drafts/new?project=${projectId}&destination=${plan.destinationId}`}
            data-testid={`draft-make-${plan.destinationId}`}
            className={ACTION}
          >
            {listingId ? "Make another Etsy draft" : "Make an Etsy draft"}
          </Link>
        </div>
      ) : null}
      <ExportPanel
        projectId={projectId}
        destinationId={plan.destinationId}
        destinationName={destination.name}
        blocker={deliveryBlocker(plan, slots)}
        mocks={mocks}
        delivered={s.on > 0 && s.delivered === s.on}
        summary={
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-serif text-lg text-foreground">
                {destination.name}
              </h2>
              <span className="font-mono text-[0.7rem] text-on-surface-mid">
                {s.ready} / {s.on} ready{s.off > 0 ? ` · ${s.off} off` : ""}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-pill bg-surface-soft">
              <div
                className="h-full rounded-pill bg-prov-recipe"
                style={{ width: `${s.on > 0 ? (s.ready / s.on) * 100 : 0}%` }}
              />
            </div>
            <ul className="flex flex-col gap-1 pt-1 font-sans text-[0.8rem] text-on-surface-mid">
              {s.delivered > 0 ? <li>{s.delivered} delivered</li> : null}
              {s.kept > 0 ? (
                <li>
                  {plural(s.kept, "photo")} of yours, kept as{" "}
                  {s.kept === 1 ? "it is" : "they are"}
                </li>
              ) : null}
              <li>{s.exact} exact, from the spec</li>
              <li>
                {s.approved} of {plural(s.made, "scene")} approved
              </li>
              {s.shared > 0 ? (
                <li>
                  {plural(s.shared, "frame")} shared from another destination,
                  free
                </li>
              ) : null}
              {s.toReview > 0 ? <li>{s.toReview} to review</li> : null}
              {s.waiting > 0 ? <li>{s.waiting} waiting</li> : null}
              {s.generating > 0 ? <li>{s.generating} generating</li> : null}
              {cost && cost.takes > 0 ? (
                <li data-testid={`destination-cost-${plan.destinationId}`}>
                  {money(cost.spentMicros)} spent
                  {cost.perApprovedMicros !== null
                    ? ` · ${money(cost.perApprovedMicros)} per approved frame`
                    : ""}
                </li>
              ) : null}
              {approvedEarlier > 0 ? (
                <li className="text-prov-brand">
                  {approvedEarlier === 1
                    ? "1 approved scene shows"
                    : `${approvedEarlier} approved scenes show`}{" "}
                  an earlier version of the product
                </li>
              ) : null}
            </ul>
          </div>
        }
      >
        {drafts ? (
          <div className="flex flex-col gap-1 border-border-soft border-t pt-3 font-sans text-[0.8rem]">
            <Link
              href={`/shops/drafts/new?project=${projectId}&destination=${plan.destinationId}`}
              data-testid={`export-${plan.destinationId}-draft`}
              className="font-semibold text-primary hover:underline studio:hidden"
            >
              {listingId ? "Make another Etsy draft" : "Make an Etsy draft"}
            </Link>
            {listingId ? (
              <Link
                href={`/shops/drafts/${listingId}`}
                data-testid={`export-${plan.destinationId}-last-draft`}
                className="text-on-surface-mid hover:text-foreground hover:underline"
              >
                Open Etsy draft {listingId}
              </Link>
            ) : (
              <span className="text-on-surface-mid">
                A draft puts these photos and the listing text in your shop,
                unpublished.
              </span>
            )}
          </div>
        ) : null}
      </ExportPanel>
    </>
  );
}
